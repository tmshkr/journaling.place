import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { RouterClient } from "@orpc/server";
import { RPCHandler } from "@orpc/server/ws";
import { Binary, type ChangeStream, type MongoClient, ObjectId } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createMongoTest } from "../mongoTest.ts";
import { type AppRouter, appRouter } from "../router.ts";
import { createTestClient } from "../testClient.ts";
import { createSignals, type Signals } from "./signals.ts";

const { mongoClient, prisma, createUser } = createMongoTest();

const salt = Buffer.from([1, 2, 3]);
const cleanUps: (() => unknown)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
});

/**
 * Signals on the test database, or on a client that stands in for it, and the
 * number of listeners they have.
 */
function testSignals(client: MongoClient = mongoClient) {
  const signals = createSignals(client);
  cleanUps.push(() => signals.close());
  let listeners = 0;
  const counted: Signals = {
    subscribe(userId, listener) {
      const unsubscribe = signals.subscribe(userId, listener);
      listeners++;
      return () => {
        listeners--;
        unsubscribe();
      };
    },
    close: () => signals.close(),
  };
  return { signals: counted, listeners: () => listeners };
}

/** The test database's client, with the Change Streams it opens replaced. */
function watching(replace: (stream: ChangeStream) => ChangeStream) {
  const collection = mongoClient.db().collection("User");
  const watch = vi.fn((...args: Parameters<typeof collection.watch>) =>
    replace(collection.watch(...args)),
  );
  const client = {
    db: () => ({
      collection: () => ({
        watch,
      }),
    }),
  } as unknown as MongoClient;
  return { client, watch };
}

async function account(signals: Signals) {
  const user = await createUser({ salt: new Binary(salt) });
  const id = user._id.toString();
  const client = createTestClient(
    { userId: id, salt },
    { prisma, mongoClient, signals },
  );
  return {
    id,
    user,
    client,
    write: () =>
      client.journal.createJournal({
        ciphertext: Buffer.from("text").toJSON(),
        iv: Buffer.from("iv").toJSON(),
      }),
  };
}

/** Calls `sync.changes`, and disconnects after the test. */
async function changesOf(client: Awaited<ReturnType<typeof account>>["client"]) {
  const stop = new AbortController();
  cleanUps.push(() => stop.abort());
  const events = await client.sync.changes(undefined, { signal: stop.signal });
  return async () => (await events.next()).value;
}

/** A listener for the user's events, subscribed until the test ends. */
function listen(signals: Signals, userId: string) {
  const listener = vi.fn();
  cleanUps.push(signals.subscribe(userId, listener));
  return listener;
}

const calledTimes = (listener: ReturnType<typeof vi.fn>, times: number) =>
  vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(times));

/** A client whose Change Streams are fakes that read as `tryNext` says. */
function fakeStreams(tryNext: (attempt: number, read: number) => unknown) {
  let attempts = 0;
  const watch = () => {
    const attempt = ++attempts;
    let reads = 0;
    let open = () => {};
    return {
      closed: false,
      once: (_event: string, listener: () => void) => (open = listener),
      tryNext: async () => {
        // As with the driver, a stream that opens does so while first read.
        const change = tryNext(attempt, ++reads);
        if (change === "open, then fail") {
          open();
          throw new Error("The stream failed");
        }
        return change;
      },
      close: async () => {},
    };
  };
  return {
    db: () => ({ collection: () => ({ watch }) }),
  } as unknown as MongoClient;
}

describe("createSignals", () => {
  it("stops calling a listener that unsubscribes", async () => {
    const signals = createSignals(mongoClient);
    cleanUps.push(() => signals.close());
    const { id, write } = await account(signals);
    const gone = vi.fn();
    const stays = vi.fn();
    const unsubscribe = signals.subscribe(id, gone);
    signals.subscribe(id, stays);
    await calledTimes(stays, 1);

    unsubscribe();
    await write();

    await calledTimes(stays, 2);
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it("keeps a later subscription when an earlier one unsubscribes twice", async () => {
    const { signals } = testSignals();
    const { id, write } = await account(signals);
    const unsubscribe = signals.subscribe(id, () => {});
    unsubscribe();
    const later = listen(signals, id);

    unsubscribe();
    await calledTimes(later, 1);
    await write();

    await calledTimes(later, 2);
  });

  it("is open once it reads a change, even without a resume token", async () => {
    const userId = new ObjectId();
    const change = { documentKey: { _id: userId } };
    const { signals } = testSignals(
      fakeStreams((_attempt, read) =>
        read === 1 ? change : new Promise((resolve) => setImmediate(resolve)),
      ),
    );

    const listener = listen(signals, userId.toString());

    // One for the stream being open, and one for the change.
    await calledTimes(listener, 2);
  });

  it("waits longer each time a stream opens and fails, until one reads", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const delays: number[] = [];
    const signals = createSignals(
      fakeStreams((attempt, read) =>
        // The twelfth stream is read once before it fails.
        attempt === 12 && read === 1 ? null : "open, then fail",
      ),
      async (delay, signal) => {
        delays.push(delay);
        // Holds the thirteenth attempt until the signals are closed.
        if (delays.length === 13) await once(signal, "abort");
      },
    );
    cleanUps.push(() => signals.close());

    signals.subscribe("user", () => {});

    await vi.waitFor(() => expect(delays).toHaveLength(13));
    expect(delays).toEqual([
      100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 30000, 30000,
      // The stream that was read starts over.
      100, 200,
    ]);
  });
});

describe("sync.changes", () => {
  it("sends an event straight away", async () => {
    const { signals } = testSignals();
    const { client } = await account(signals);

    await expect((await changesOf(client))()).resolves.toBe("changed");
  });

  it("sends the first event only once the Change Stream is open", async () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    const { client: gated } = watching((stream) => {
      const tryNext = stream.tryNext.bind(stream);
      stream.tryNext = async () => {
        await opened;
        return tryNext();
      };
      return stream;
    });
    const { signals } = testSignals(gated);
    const { id, write } = await account(signals);

    const listener = listen(signals, id);
    // Too early for the stream to deliver it.
    await write();
    expect(listener).not.toHaveBeenCalled();
    open();

    await calledTimes(listener, 1);
  });

  it("sends an event for a write made as soon as the first one arrives", async () => {
    for (let i = 0; i < 5; i++) {
      const { signals } = testSignals();
      const { client, write } = await account(signals);
      const next = await changesOf(client);
      await next();

      await write();

      await expect(next()).resolves.toBe("changed");
    }
  });

  it("sends an event after a write commits, and none for a write that fails", async () => {
    const { signals } = testSignals();
    const { id, client, write } = await account(signals);
    const other = await account(signals);
    const listener = listen(signals, id);
    const otherListener = listen(signals, other.id);
    await calledTimes(listener, 1);
    await calledTimes(otherListener, 1);
    const entry = () => ({
      id: new ObjectId().toString(),
      contentId: "content",
      salt: salt.toString("base64"),
      ciphertext: Buffer.from("text").toString("base64"),
      iv: Buffer.alloc(12).toString("base64"),
      status: "ACTIVE" as const,
      version: 0,
      prompt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      trashedAt: null,
    });

    // The first row is written before the second one is refused.
    await expect(
      client.sync.push({
        salt: salt.toString("base64"),
        rows: [
          { entry: entry(), base: null },
          { entry: { ...entry(), iv: null }, base: null },
        ],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // The stream delivers in order, so once this write arrives, an event for
    // the failed one would have too.
    await other.write();
    await calledTimes(otherListener, 2);
    expect(listener).toHaveBeenCalledTimes(1);

    await write();
    await calledTimes(listener, 2);
  });

  it("doesn't send one user's events to another", async () => {
    const { signals } = testSignals();
    const one = await account(signals);
    const other = await account(signals);
    const oneListener = listen(signals, one.id);
    const otherListener = listen(signals, other.id);
    await calledTimes(oneListener, 1);
    await calledTimes(otherListener, 1);

    await one.write();
    await other.write();

    // The stream delivers in order, so one's write has been handled by now.
    await calledTimes(otherListener, 2);
    expect(oneListener).toHaveBeenCalledTimes(2);
  });

  it("sends one event for several that the client hasn't taken", async () => {
    let send!: () => void;
    const { client } = await account({
      subscribe: (_userId, listener) => {
        send = listener;
        listener();
        return () => {};
      },
      close: async () => {},
    });
    const next = await changesOf(client);
    await next();

    send();
    send();
    await expect(next()).resolves.toBe("changed");

    const later = next();
    const waiting = new Promise((resolve) => setImmediate(resolve, "waiting"));
    await expect(Promise.race([later, waiting])).resolves.toBe("waiting");
    send();
    await expect(later).resolves.toBe("changed");
  });

  describe("over a WebSocket", () => {
    async function connect(signals: Signals) {
      const { user } = await account(signals);
      const handler = new RPCHandler(appRouter);
      const server = new WebSocketServer({ port: 0 });
      server.on("connection", (ws) =>
        handler.upgrade(ws, {
          context: {
            session: Promise.resolve({ userId: user._id.toString(), salt }),
            prisma,
            mongoClient,
            signals,
          },
        }),
      );
      await new Promise((resolve) => server.on("listening", resolve));
      const { port } = server.address() as AddressInfo;
      const websocket = new WebSocket(`ws://localhost:${port}`);
      cleanUps.push(() => {
        websocket.terminate();
        server.close();
      });
      const client: RouterClient<AppRouter> = createORPCClient(
        new RPCLink({ websocket: websocket as any }),
      );
      return { client, websocket };
    }

    it("stops listening when the client stops", async () => {
      const { signals, listeners } = testSignals();
      const { client } = await connect(signals);

      for await (const event of await client.sync.changes()) {
        expect(event).toBe("changed");
        expect(listeners()).toBe(1);
        break;
      }

      await vi.waitFor(() => expect(listeners()).toBe(0));
    });

    it("stops listening when the client disconnects", async () => {
      const { signals, listeners } = testSignals();
      const { client, websocket } = await connect(signals);
      const events = await client.sync.changes();
      await events.next();
      // Waiting for a change when the connection drops.
      events.next().catch(() => {});

      websocket.terminate();

      await vi.waitFor(() => expect(listeners()).toBe(0));
    });
  });

  describe("when the Change Stream fails", () => {
    const silenceErrors = () =>
      vi.spyOn(console, "error").mockImplementation(() => {});

    it("opens another, and sends every subscriber an event", async () => {
      const consoleError = silenceErrors();
      let reopen!: () => void;
      const reopened = new Promise<void>((resolve) => (reopen = resolve));
      const streams: ChangeStream[] = [];
      const { client, watch } = watching((stream) => {
        // The next stream opens only once there's a write to miss.
        if (streams.push(stream) === 2) {
          const tryNext = stream.tryNext.bind(stream);
          stream.tryNext = async () => {
            await reopened;
            return tryNext();
          };
        }
        return stream;
      });
      const { signals } = testSignals(client);
      const one = await account(signals);
      const other = await account(signals);
      const oneListener = listen(signals, one.id);
      const otherListener = listen(signals, other.id);
      await calledTimes(oneListener, 1);
      await calledTimes(otherListener, 1);

      await streams[0].close();
      // No stream is open to deliver this one.
      await one.write();
      reopen();

      await calledTimes(oneListener, 2);
      await calledTimes(otherListener, 2);
      expect(watch).toHaveBeenCalledTimes(2);
      expect(consoleError).toHaveBeenCalledTimes(1);

      await one.write();
      await calledTimes(oneListener, 3);
    });

    it("still sends a first event if it can't be opened, and keeps trying", async () => {
      const consoleError = silenceErrors();
      let allowed = false;
      const { client, watch } = watching((stream) => {
        if (!allowed) {
          stream.tryNext = () =>
            Promise.reject(new Error("Not authorized on secret-marker"));
        }
        return stream;
      });
      const { signals } = testSignals(client);
      const one = await account(signals);
      const later = await account(signals);

      const oneListener = listen(signals, one.id);
      await calledTimes(oneListener, 1);
      // Subscribing between two attempts.
      const laterListener = listen(signals, later.id);
      await calledTimes(laterListener, 1);
      await vi.waitFor(() => expect(watch.mock.calls.length).toBeGreaterThan(2));
      // Failed attempts don't repeat the first event.
      expect(oneListener).toHaveBeenCalledTimes(1);
      // Only what kind of error it was is logged.
      expect(consoleError).toHaveBeenCalled();
      expect(inspect(consoleError.mock.calls)).not.toContain("secret-marker");

      allowed = true;
      await vi.waitFor(
        () => {
          expect(oneListener).toHaveBeenCalledTimes(2);
          expect(laterListener).toHaveBeenCalledTimes(2);
        },
        { timeout: 5000 },
      );
      await one.write();
      await calledTimes(oneListener, 3);
    });
  });
});
