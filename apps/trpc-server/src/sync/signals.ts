import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";
import { ENTRIES_CHANGED } from "./userWrite.ts";

export interface Signals {
  /**
   * Calls `listener` when the user's entries may have changed: once changes are
   * being listened for, or the attempt to has failed, and again after each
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
 * Listens for every user's changes with one connection to Postgres, outside of
 * Prisma's pool. It connects with the first subscription, and again whenever the
 * connection is lost.
 *
 * @param options.url - Has to lead to Postgres itself, or to a pooler that keeps
 *   sessions: one that shares connections between transactions loses `LISTEN`.
 * @param options.checkInterval - In ms, how often to check the connection, which
 *   can be lost without an error.
 * @param options.checkTimeout - In ms, how long the server may take to answer.
 * @param options.wait - Between two attempts to connect. Replaced in tests.
 */
export function createSignals({
  url,
  checkInterval = 30_000,
  checkTimeout = 10_000,
  wait = (delay, signal) => sleep(delay, undefined, { signal }),
}: {
  url: string | (() => string);
  checkInterval?: number;
  checkTimeout?: number;
  wait?: Wait;
}): Signals {
  // By user id.
  const subscribers = new Map<string, Set<Listener>>();
  const closing = new AbortController();
  let state: "opening" | "listening" | "broken" = "opening";
  let watching: Promise<void> | undefined;
  let delay = FIRST_DELAY_MS;

  function sendToAll() {
    for (const ofUser of subscribers.values()) {
      ofUser.forEach((listener) => listener());
    }
  }

  /** Stays connected until `close`. Never rejects. */
  async function watch() {
    while (!closing.signal.aborted) {
      try {
        await listenUntilItFails();
      } catch (error) {
        if (closing.signal.aborted) return;
        logFailure(error);
        // Those who are waiting for the connection hear from it anyway.
        if (state === "opening") sendToAll();
        state = "broken";
        await wait(delay, closing.signal).catch(() => {});
        delay = Math.min(delay * 2, MAX_DELAY_MS);
      }
    }
  }

  /** Always rejects in the end, also when it's closed. */
  async function listenUntilItFails() {
    const client = new Client({
      connectionString: typeof url === "string" ? url : url(),
      connectionTimeoutMillis: checkTimeout,
      query_timeout: checkTimeout,
    });
    // Stops what this connection still waits for once it's done with.
    const done = new AbortController();
    const lost = new Promise<never>((_, reject) => {
      // The client reports a lost connection only here, and without a listener
      // that would stop the server.
      client.on("error", reject);
      client.on("end", () => reject(new Error("The connection has ended")));
      closing.signal.addEventListener("abort", reject, { signal: done.signal });
    });
    lost.catch(() => {});
    const unlessLost = <T>(step: Promise<T>) => Promise.race([step, lost]);

    client.on("notification", ({ payload }) => {
      delay = FIRST_DELAY_MS;
      subscribers.get(payload ?? "")?.forEach((listener) => listener());
    });

    try {
      await unlessLost(client.connect());
      await unlessLost(client.query(`LISTEN ${ENTRIES_CHANGED}`));
      state = "listening";
      // Changes made while nothing was listening were missed.
      sendToAll();

      while (true) {
        await unlessLost(
          sleep(checkInterval, undefined, { signal: done.signal }),
        );
        await unlessLost(client.query("SELECT 1"));
        // Only now, because a connection can open and then fail every time.
        delay = FIRST_DELAY_MS;
      }
    } finally {
      done.abort();
      // Not awaited: a connection that hangs may never end.
      client.end().catch(() => {});
    }
  }

  return {
    subscribe(userId, listener) {
      const ofUser = subscribers.get(userId) ?? new Set();
      subscribers.set(userId, ofUser.add(listener));

      watching ??= watch();
      // While the first connection is opening, `watch` makes this call.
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
      await watching;
    },
  };
}

// Only what kind of error it is: a message could name a user or a host.
function logFailure(error: unknown) {
  const { code, name } = error as { code?: string; name?: string };
  console.error(`Listening for changes failed (${code ?? name}), trying again`);
}
