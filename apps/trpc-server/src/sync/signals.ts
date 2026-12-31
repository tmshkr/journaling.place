import { setTimeout as sleep } from "node:timers/promises";
import type {
  ChangeStream,
  ChangeStreamUpdateDocument,
  MongoClient,
} from "mongodb";
import type { UserDocument } from "./documents.ts";

export interface Signals {
  /**
   * Calls `listener` when the user's entries may have changed: once changes are
   * being watched for, or the attempt to watch has failed, and again after each
   * change. A call carries nothing, and only means that the listener should
   * pull from its own checkpoint. Returns a function that unsubscribes.
   */
  subscribe(userId: string, listener: Listener): () => void;
  close(): Promise<void>;
}

type Listener = () => void;

/** Resolves after `delay` ms, and rejects once `signal` aborts. */
type Wait = (delay: number, signal: AbortSignal) => Promise<unknown>;

const FIRST_DELAY_MS = 100;
const MAX_DELAY_MS = 30_000;

/**
 * Watches every user's `syncSeq` with one Change Stream. `wait` is replaced in
 * tests.
 */
export function createSignals(
  mongoClient: MongoClient,
  wait: Wait = (delay, signal) => sleep(delay, undefined, { signal }),
): Signals {
  // By user id.
  const subscribers = new Map<string, Set<Listener>>();
  const closing = new AbortController();
  let stream: ChangeStream<UserDocument> | undefined;
  let state: "opening" | "listening" | "broken" = "opening";
  let watching: Promise<void> | undefined;

  function sendToAll() {
    for (const ofUser of subscribers.values()) {
      ofUser.forEach((listener) => listener());
    }
  }

  function deliver(change: ChangeStreamUpdateDocument<UserDocument>) {
    subscribers
      .get(change.documentKey._id.toString())
      ?.forEach((listener) => listener());
  }

  /** Keeps a Change Stream open until `close`. Never rejects. */
  async function watch() {
    let delay = FIRST_DELAY_MS;
    while (!closing.signal.aborted) {
      try {
        stream = mongoClient
          .db()
          .collection<UserDocument>("User")
          .watch([
            {
              $match: {
                operationType: "update",
                "updateDescription.updatedFields.syncSeq": { $exists: true },
              },
            },
          ]);

        let open = false;
        const opened = () => {
          if (open) return;
          open = true;
          state = "listening";
          // Changes made while no stream was open were missed.
          sendToAll();
        };
        // The server gives a stream its first resume token as it opens it,
        // and every change after that is delivered. It doesn't if the stream
        // has changes right away, so reading one counts too.
        stream.once("resumeTokenChanged", opened);

        // Reading is what opens the stream.
        while (!closing.signal.aborted) {
          const change = await stream.tryNext();
          if (change) {
            opened();
            deliver(change as ChangeStreamUpdateDocument<UserDocument>);
          }
          // A closed stream returns null without waiting.
          if (stream.closed) throw new Error("The Change Stream was closed");
          // Only now, because a stream can open and then fail every time.
          delay = FIRST_DELAY_MS;
        }
      } catch (error) {
        if (closing.signal.aborted) return;
        logFailure(error);
        // Those who are waiting for it to open hear from it anyway.
        if (state === "opening") sendToAll();
        state = "broken";
        await stream?.close().catch(() => {});
        await wait(delay, closing.signal).catch(() => {});
        delay = Math.min(delay * 2, MAX_DELAY_MS);
      }
    }
  }

  return {
    subscribe(userId, listener) {
      const ofUser = subscribers.get(userId) ?? new Set();
      subscribers.set(userId, ofUser.add(listener));

      watching ??= watch();
      // While the first stream is opening, `watch` makes this call.
      if (state !== "opening") listener();

      return () => {
        ofUser.delete(listener);
        // The user may have a new set by now.
        if (!ofUser.size && subscribers.get(userId) === ofUser) {
          subscribers.delete(userId);
        }
      };
    },

    async close() {
      closing.abort();
      await stream?.close().catch(() => {});
      await watching;
    },
  };
}

// Only what kind of error it is: a message could name a document.
function logFailure(error: unknown) {
  const { codeName, name } = error as { codeName?: string; name?: string };
  console.error(
    `The Change Stream failed (${codeName ?? name}), trying again`,
  );
}
