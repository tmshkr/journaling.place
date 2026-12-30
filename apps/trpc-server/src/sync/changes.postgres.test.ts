import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { RouterClient } from "@orpc/server";
import { RPCHandler } from "@orpc/server/ws";
import { createId } from "common/ids.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createPostgresTest } from "../postgresTest.ts";
import { pushEntry } from "../pushEntry.ts";
import { type AppRouter, appRouter } from "../router.ts";
import { createTestClient } from "../testClient.ts";
import { createProxy } from "../testProxy.ts";
import { createSignals, type Signals } from "./signals.ts";

const { prisma, url, createUser } = createPostgresTest();

const salt = new Uint8Array([1, 2, 3]);
const base64Salt = Buffer.from(salt).toString("base64");
const cleanUps: (() => unknown)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
});

/** Signals from the test database, and the number of listeners they have. */
function testSignals(
  options: Partial<Parameters<typeof createSignals>[0]> = {},
) {
  const signals = createSignals({ url, ...options });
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

/** A proxy before the test database, closed after the test. */
async function testProxy(
  options: Omit<Parameters<typeof createProxy>[0], "url"> = {},
) {
  const proxy = await createProxy({ url, ...options });
  cleanUps.push(() => proxy.close());
  return proxy;
}

async function account(signals: Signals) {
  const user = await createUser({ salt });
  const { id } = user;
  const client = createTestClient({ userId: id, salt }, { prisma, signals });
  return {
    id,
    user,
    client,
    write: () => pushEntry(client, salt),
  };
}

/** Calls `sync.changes`, and disconnects after the test. */
async function changesOf(
  client: Awaited<ReturnType<typeof account>>["client"],
) {
  const stop = new AbortController();
  cleanUps.push(() => stop.abort());
  const events = await client.sync.changes(undefined, { signal: stop.signal });
  return async () => (await events.next()).value;
}

const silenceErrors = () =>
  vi.spyOn(console, "error").mockImplementation(() => {});

/** A listener for the user's events, subscribed until the test ends. */
function listen(signals: Signals, userId: string) {
  const listener = vi.fn();
  cleanUps.push(signals.subscribe(userId, listener));
  return listener;
}

const calledTimes = (listener: ReturnType<typeof vi.fn>, times: number) =>
  vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(times));

describe("createSignals", () => {
  it("stops calling a listener that unsubscribes", async () => {
    const signals = createSignals({ url });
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

  it("waits longer each time a connection opens and fails, until a check succeeds", async () => {
    silenceErrors();
    const delays: number[] = [];
    const proxy = await testProxy({
      // The twelfth connection answers a check before it fails.
      onReply: ({ attempt, text, connection }) => {
        const last = attempt === 12 ? "SELECT 1\0" : "LISTEN\0";
        if (text.includes(last)) connection.cut();
      },
    });
    const { signals } = testSignals({
      url: proxy.url,
      checkInterval: 50,
      wait: async (delay, signal) => {
        delays.push(delay);
        // Holds the thirteenth attempt until the signals are closed.
        if (delays.length === 13) await once(signal, "abort");
      },
    });

    signals.subscribe("user", () => {});

    await vi.waitFor(() => expect(delays).toHaveLength(13), { timeout: 5000 });
    expect(delays).toEqual([
      100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 30000, 30000,
      // The connection that answered starts over.
      100, 200,
    ]);
  });

  it("closes while it's connecting", async () => {
    const proxy = await testProxy({ onConnect: () => new Promise(() => {}) });
    const signals = createSignals({ url: proxy.url });
    signals.subscribe("user", () => {});
    await vi.waitFor(() => expect(proxy.connections).toHaveLength(1));

    await signals.close();
  });
});

describe("sync.changes", () => {
  it("sends an event straight away", async () => {
    const { signals } = testSignals();
    const { client } = await account(signals);

    await expect((await changesOf(client))()).resolves.toBe("changed");
  });

  it("sends the first event only once it's listening", async () => {
    let open!: (allow: boolean) => void;
    const opened = new Promise<boolean>((resolve) => (open = resolve));
    const proxy = await testProxy({ onConnect: () => opened });
    const { signals } = testSignals({ url: proxy.url });
    const { id, write } = await account(signals);

    const listener = listen(signals, id);
    // Too early to be delivered.
    await write();
    expect(listener).not.toHaveBeenCalled();
    open(true);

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
      id: createId(),
      contentId: "content",
      salt: base64Salt,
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
        salt: base64Salt,
        rows: [
          { entry: entry(), base: null },
          { entry: { ...entry(), iv: null }, base: null },
        ],
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Postgres delivers in order, so once this write arrives, an event for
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

    // Postgres delivers in order, so one's write has been handled by now.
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
            session: Promise.resolve({ userId: user.id, salt }),
            prisma,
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

  describe("when the connection fails", () => {
    /** Signals through a proxy, with a listener each for two users. */
    async function twoListeners({
      onConnect,
      ...options
    }: Partial<Parameters<typeof createSignals>[0]> &
      Pick<Parameters<typeof createProxy>[0], "onConnect"> = {}) {
      const consoleError = silenceErrors();
      const proxy = await testProxy({ onConnect });
      const { signals } = testSignals({ url: proxy.url, ...options });
      const one = await account(signals);
      const other = await account(signals);
      const oneListener = listen(signals, one.id);
      const otherListener = listen(signals, other.id);
      await calledTimes(oneListener, 1);
      await calledTimes(otherListener, 1);
      return { consoleError, proxy, one, oneListener, otherListener };
    }

    it("reconnects when the server ends the connection, and tells every subscriber", async () => {
      let reopen!: (allow: boolean) => void;
      const reopened = new Promise<boolean>((resolve) => (reopen = resolve));
      const { consoleError, proxy, one, oneListener, otherListener } =
        await twoListeners({
          // The next connection opens only once there's a write to miss.
          onConnect: (attempt) => (attempt === 2 ? reopened : true),
        });

      const ended = await prisma.$queryRaw`
        SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE datname = current_database() AND query LIKE 'LISTEN%'`;
      expect(ended).toHaveLength(1);
      await vi.waitFor(() => expect(proxy.connections).toHaveLength(2));
      // Nothing is listening for this one.
      await one.write();
      reopen(true);

      await calledTimes(oneListener, 2);
      await calledTimes(otherListener, 2);
      expect(proxy.connections).toHaveLength(2);
      expect(consoleError).toHaveBeenCalledTimes(1);

      await one.write();
      await calledTimes(oneListener, 3);
    });

    it("notices a connection that hangs without an error, and reconnects", async () => {
      const { proxy, one, oneListener, otherListener } = await twoListeners({
        checkInterval: 50,
        checkTimeout: 300,
      });

      proxy.connections[0].freeze();
      await one.write();

      await calledTimes(oneListener, 2);
      await calledTimes(otherListener, 2);
      expect(proxy.connections).toHaveLength(2);
    });

    // An error that nothing listens for would.
    it("doesn't stop the server when the connection fails while idle", async () => {
      const uncaught = vi.fn();
      process.on("uncaughtException", uncaught);
      cleanUps.push(() => process.off("uncaughtException", uncaught));
      const { proxy, oneListener } = await twoListeners();

      proxy.connections[0].cut();

      await calledTimes(oneListener, 2);
      expect(uncaught).not.toHaveBeenCalled();
    });

    it("still sends a first event if it can't connect, and keeps trying", async () => {
      const consoleError = silenceErrors();
      let allowed = false;
      const proxy = await testProxy({ onConnect: () => allowed });
      const { signals } = testSignals({ url: proxy.url });
      const one = await account(signals);
      const later = await account(signals);

      const oneListener = listen(signals, one.id);
      await calledTimes(oneListener, 1);
      // Subscribing between two attempts.
      const laterListener = listen(signals, later.id);
      await calledTimes(laterListener, 1);
      await vi.waitFor(() =>
        expect(proxy.connections.length).toBeGreaterThan(2),
      );
      // Failed attempts don't repeat the first event.
      expect(oneListener).toHaveBeenCalledTimes(1);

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
      expect(consoleError).toHaveBeenCalled();
    });

    // Its message could name a user or a host.
    it("logs only what kind of error it was", async () => {
      const consoleError = silenceErrors();
      const wrong = new URL(url);
      wrong.username = "secret-marker";
      const { signals } = testSignals({ url: wrong.href });

      const listener = listen(signals, createId());

      await calledTimes(listener, 1);
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining("28P01"),
      );
      expect(inspect(consoleError.mock.calls)).not.toContain("secret-marker");
    });
  });
});
