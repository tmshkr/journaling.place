import type { AddressInfo } from "node:net";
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

const { mongoClient, prisma, users, createUser } = createMongoTest();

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
        findOne: collection.findOne.bind(collection),
      }),
    }),
  } as unknown as MongoClient;
  return { client, watch };
}

async function account(signals: Signals, syncSeq = 0) {
  const user = await createUser({ salt: new Binary(salt), syncSeq });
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
    syncSeq: async () => (await users.findOne({ _id: user._id }))!.syncSeq!,
  };
}

/** Calls `sync.changes`, and disconnects after the test. */
async function changesOf(client: Awaited<ReturnType<typeof account>>["client"]) {
  const stop = new AbortController();
  cleanUps.push(() => stop.abort());
  const events = await client.sync.changes(undefined, { signal: stop.signal });
  return async () => (await events.next()).value;
}

/** Every number that the signals send for the user. */
function listen(signals: Signals, userId: string) {
  const received: number[] = [];
  cleanUps.push(signals.subscribe(userId, (seq) => received.push(seq)));
  return received;
}

describe("sync.changes", () => {
  it("sends an event straight away", async () => {
    const { signals } = testSignals();
    const { client } = await account(signals, 7);

    await expect((await changesOf(client))()).resolves.toEqual({ seq: 7 });
  });

  it("reads the number once the Change Stream is open, so that no write is missed", async () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    const { client: gated, watch } = watching((stream) => {
      const tryNext = stream.tryNext.bind(stream);
      stream.tryNext = async () => {
        await opened;
        return tryNext();
      };
      return stream;
    });
    const { signals } = testSignals(gated);
    const { client, write } = await account(signals);

    const next = await changesOf(client);
    const first = next();
    await vi.waitFor(() => expect(watch).toHaveBeenCalled());
    // Too early for the stream to deliver it.
    await write();
    open();

    await expect(first).resolves.toEqual({ seq: 1 });
  });

  it("sends an event for a write made as soon as the first one arrives", async () => {
    for (let i = 0; i < 5; i++) {
      const { signals } = testSignals();
      const { client, write } = await account(signals);
      const next = await changesOf(client);
      await next();

      await write();

      await expect(next()).resolves.toEqual({ seq: 1 });
    }
  });

  it("sends an event after a write commits, and none for a write that fails", async () => {
    const { signals } = testSignals();
    const { id, client, write, syncSeq } = await account(signals);
    const received = listen(signals, id);
    await vi.waitFor(() => expect(received).toEqual([0]));
    const next = await changesOf(client);
    await next();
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
    await write();
    await write();

    await vi.waitFor(async () =>
      expect(received.at(-1)).toBe(await syncSeq()),
    );
    expect(received).toEqual([0, 1, 2]);
    await expect(next()).resolves.toEqual({ seq: 2 });
  });

  it("doesn't send one user's events to another", async () => {
    const { signals } = testSignals();
    const one = await account(signals);
    const other = await account(signals, 100);
    const receivedByOne = listen(signals, one.id);
    const receivedByOther = listen(signals, other.id);
    await vi.waitFor(() => {
      expect(receivedByOne).toEqual([0]);
      expect(receivedByOther).toEqual([100]);
    });

    await one.write();
    await other.write();

    // The stream delivers in order, so one's write has been handled by now.
    await vi.waitFor(() => expect(receivedByOther).toContain(101));
    expect(receivedByOne).toEqual([0, 1]);
    expect(receivedByOther).toEqual([100, 101]);
  });

  it("keeps only the latest of the events a client hasn't taken", async () => {
    let send!: (seq: number) => void;
    const { client } = await account({
      subscribe: (_userId, listener) => {
        send = listener;
        listener(1);
        return () => {};
      },
      close: async () => {},
    });
    const next = await changesOf(client);
    await next();

    send(2);
    send(3);
    await expect(next()).resolves.toEqual({ seq: 3 });

    const later = next();
    send(4);
    await expect(later).resolves.toEqual({ seq: 4 });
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
        expect(event).toEqual({ seq: 0 });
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
      const other = await account(signals, 100);
      const receivedByOne = listen(signals, one.id);
      const receivedByOther = listen(signals, other.id);
      await vi.waitFor(() => {
        expect(receivedByOne).toEqual([0]);
        expect(receivedByOther).toEqual([100]);
      });

      await streams[0].close();
      // No stream is open to deliver this one.
      await one.write();
      reopen();

      await vi.waitFor(() => {
        expect(receivedByOne).toEqual([0, 1]);
        expect(receivedByOther).toEqual([100, 100]);
      });
      expect(watch).toHaveBeenCalledTimes(2);
      expect(consoleError).toHaveBeenCalledTimes(1);

      await one.write();
      await vi.waitFor(() => expect(receivedByOne).toEqual([0, 1, 2]));
    });

    it("still sends a first event if it can't be opened, and keeps trying", async () => {
      silenceErrors();
      let allowed = false;
      const { client, watch } = watching((stream) => {
        if (!allowed) {
          stream.tryNext = () => Promise.reject(new Error("Not authorized"));
        }
        return stream;
      });
      const { signals } = testSignals(client);
      const one = await account(signals, 5);
      const later = await account(signals, 9);

      const receivedByOne = listen(signals, one.id);
      await vi.waitFor(() => expect(receivedByOne).toEqual([5]));
      // Subscribing between two attempts.
      const receivedByLater = listen(signals, later.id);
      await vi.waitFor(() => expect(receivedByLater).toEqual([9]));
      await vi.waitFor(() => expect(watch.mock.calls.length).toBeGreaterThan(2));
      // Failed attempts don't repeat the first event.
      expect(receivedByOne).toEqual([5]);

      allowed = true;
      await vi.waitFor(
        () => {
          expect(receivedByOne).toEqual([5, 5]);
          expect(receivedByLater).toEqual([9, 9]);
        },
        { timeout: 5000 },
      );
      await one.write();
      await vi.waitFor(() => expect(receivedByOne).toEqual([5, 5, 6]));
    });

    it("reads a number again if that fails", async () => {
      silenceErrors();
      let failures = 1;
      const collection = mongoClient.db().collection("User");
      const { signals } = testSignals({
        db: () => ({
          collection: () => ({
            watch: collection.watch.bind(collection),
            findOne: async (...args: Parameters<typeof collection.findOne>) => {
              if (failures-- > 0) throw new Error("database is down");
              return collection.findOne(...args);
            },
          }),
        }),
      } as unknown as MongoClient);
      const { id } = await account(signals, 3);

      const received = listen(signals, id);

      await vi.waitFor(() => expect(received).toEqual([3]));
    });
  });
});
