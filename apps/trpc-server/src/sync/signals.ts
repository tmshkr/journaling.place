import { setTimeout as sleep } from "node:timers/promises";
import {
  type ChangeStream,
  type ChangeStreamUpdateDocument,
  type MongoClient,
  ObjectId,
} from "mongodb";
import type { UserDocument } from "./userWrite.ts";

export interface Signals {
  /**
   * Calls `listener` with the user's `syncSeq` as soon as changes to it are
   * being watched, and again whenever it may have changed. Returns a function
   * that unsubscribes.
   */
  subscribe(userId: string, listener: Listener): () => void;
  close(): Promise<void>;
}

type Listener = (seq: number) => void;

interface Subscriber {
  userId: string;
  listener: Listener;
  /** How many changes the Change Stream has delivered to it. */
  changes: number;
}

const FIRST_DELAY_MS = 100;
const MAX_DELAY_MS = 30_000;

const nextDelay = (delay: number) => Math.min(delay * 2, MAX_DELAY_MS);

/** Watches every user's `syncSeq` with one Change Stream. */
export function createSignals(mongoClient: MongoClient): Signals {
  // By user id.
  const subscribers = new Map<string, Set<Subscriber>>();
  const closing = new AbortController();
  let stream: ChangeStream<UserDocument> | undefined;
  let state: "opening" | "listening" | "broken" = "opening";
  let watching: Promise<void> | undefined;

  const users = () => mongoClient.db().collection<UserDocument>("User");

  // Rejects once closed, which ends whatever was waiting.
  const wait = (delay: number) =>
    sleep(delay, undefined, { signal: closing.signal });

  function sendToAll() {
    for (const ofUser of subscribers.values()) {
      ofUser.forEach(sendCurrent);
    }
  }

  /** Reads the number and sends it, trying until it succeeds. */
  async function sendCurrent(subscriber: Subscriber) {
    const { userId, listener } = subscriber;
    let delay = FIRST_DELAY_MS;
    while (subscribers.get(userId)?.has(subscriber)) {
      const changesBefore = subscriber.changes;
      try {
        const user = await users().findOne(
          { _id: new ObjectId(userId) },
          { projection: { syncSeq: 1 } },
        );
        // A change delivered during the read may be newer than what was read.
        if (subscriber.changes === changesBefore) {
          listener(user?.syncSeq ?? 0);
        }
        return;
      } catch (error) {
        logFailure("Couldn't read a syncSeq", error);
        await wait(delay).catch(() => {});
        if (closing.signal.aborted) return;
        delay = nextDelay(delay);
      }
    }
  }

  function deliver(change: ChangeStreamUpdateDocument<UserDocument>) {
    const seq = change.updateDescription.updatedFields!.syncSeq!;
    subscribers.get(change.documentKey._id.toString())?.forEach((subscriber) => {
      subscriber.changes++;
      subscriber.listener(seq);
    });
  }

  /** Keeps a Change Stream open until `close`. Never rejects. */
  async function watch() {
    let delay = FIRST_DELAY_MS;
    while (!closing.signal.aborted) {
      try {
        stream = users().watch([
          {
            $match: {
              operationType: "update",
              "updateDescription.updatedFields.syncSeq": { $exists: true },
            },
          },
        ]);
        // The server gives a stream its first resume token as it opens it,
        // and every change after that is delivered.
        stream.once("resumeTokenChanged", () => {
          state = "listening";
          delay = FIRST_DELAY_MS;
          // Changes made while no stream was open were missed.
          sendToAll();
        });

        // Reading is what opens the stream.
        while (!closing.signal.aborted) {
          const change = await stream.tryNext();
          if (change) deliver(change as ChangeStreamUpdateDocument<UserDocument>);
          // A closed stream returns null without waiting.
          if (stream.closed) throw new Error("The Change Stream was closed");
        }
      } catch (error) {
        if (closing.signal.aborted) return;
        logFailure("The Change Stream failed", error);
        // Those who are waiting for it to open get their first number anyway.
        if (state === "opening") sendToAll();
        state = "broken";
        await stream?.close().catch(() => {});
        await wait(delay).catch(() => {});
        delay = nextDelay(delay);
      }
    }
  }

  return {
    subscribe(userId, listener) {
      const subscriber = { userId, listener, changes: 0 };
      const ofUser = subscribers.get(userId) ?? new Set();
      subscribers.set(userId, ofUser.add(subscriber));

      watching ??= watch();
      // While the stream is opening, `watch` sends the first number.
      if (state !== "opening") sendCurrent(subscriber);

      return () => {
        ofUser.delete(subscriber);
        if (!ofUser.size) subscribers.delete(userId);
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
function logFailure(what: string, error: unknown) {
  const { codeName, name } = error as { codeName?: string; name?: string };
  console.error(`${what} (${codeName ?? name}), trying again`);
}
