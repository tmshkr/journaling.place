import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { RouterClient } from "@orpc/server";
import { JournalStatus, type User } from "@prisma/client";
import { ObjectId } from "mongodb";
import { createTRPCProxyClient, createWSClient, wsLink } from "@trpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import "common/mongo/mock.ts";
import { prismaMock } from "common/prisma/mock.ts";
import { createServer } from "./createServer.ts";
import type { AppRouter } from "./router.ts";
import { getSession } from "./session.ts";

vi.mock("./session.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./session.ts")>()),
  getSession: vi.fn(),
}));

const unsubscribe = vi.hoisted(() => vi.fn());

vi.mock("./sync/signals.ts", () => ({
  createSignals: () => ({
    subscribe: (_userId, listener) => {
      listener();
      return unsubscribe;
    },
  }),
}));

// These tests are about the connection, so writes go to a fake transaction in
// which every entry is active. The writers have their own tests with MongoDB.
vi.mock("./sync/userWrite.ts", () => ({
  userWrite: async (_client, _userId, _key, write) =>
    write({
      user: { _id: new ObjectId() },
      journals: {
        insertOne: async () => {},
        findOne: async () => ({ status: "ACTIVE" }),
      },
      nextSeq: () => 1,
    }),
}));

let server: Server;
let url: string;
let user: User;
let consoleError: ReturnType<typeof vi.spyOn>;
let consoleLog: ReturnType<typeof vi.spyOn>;
const closeClients: (() => void)[] = [];

beforeEach(async () => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  consoleLog = vi
    .spyOn(console, "log")
    .mockReset()
    .mockImplementation(() => {});
  prismaMock.journal.findMany.mockResolvedValue([]);
  user = await prismaMock.user.create({
    data: { email: "test@journaling.place" },
  });
  vi.mocked(getSession)
    .mockReset()
    .mockResolvedValue({ userId: user.id, salt: null });

  server = createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  url = `ws://localhost:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  closeClients.splice(0).forEach((close) => close());
  server.close();
});

const activeEntry = () =>
  prismaMock.journal.create({
    data: { authorId: user.id, status: JournalStatus.ACTIVE },
  });

const closed = (websocket: WebSocket) =>
  new Promise<number>((resolve) => websocket.on("close", resolve));

describe("/orpc", () => {
  function connect(): RouterClient<AppRouter> {
    const websocket = new WebSocket(`${url}/orpc`);
    closeClients.push(() => websocket.close());
    return createORPCClient(new RPCLink({ websocket: websocket as any }));
  }

  it("answers a client", async () => {
    await expect(connect().journal.getTestJournals()).resolves.toEqual([]);
  });

  it("answers a call made before the session is loaded", async () => {
    vi.mocked(getSession).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { userId: user.id, salt: null };
    });
    await expect(connect().journal.getTestJournals()).resolves.toEqual([]);
  });

  it("rejects a client that isn't signed in", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    await expect(connect().journal.getTestJournals()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  // Otherwise every later call on the connection would fail too. The web app's
  // client reconnects when it's closed.
  it("closes the connection if the session can't be loaded", async () => {
    vi.mocked(getSession).mockRejectedValue(new Error("database is down"));
    const websocket = new WebSocket(`${url}/orpc`);
    closeClients.push(() => websocket.close());
    await expect(closed(websocket)).resolves.toBe(1011);
  });

  it("keeps the connection of a client that isn't signed in", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    const websocket = new WebSocket(`${url}/orpc`);
    closeClients.push(() => websocket.close());
    const outcome = Promise.race([
      closed(websocket),
      new Promise((resolve) => setTimeout(() => resolve("open"), 100)),
    ]);
    await expect(outcome).resolves.toBe("open");
  });

  it("streams events until the client stops", async () => {
    const events: string[] = [];
    for await (const event of await connect().sync.changes()) {
      events.push(event);
      break;
    }

    expect(events).toEqual(["changed"]);
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalled());
  });

  it("rejects invalid input", async () => {
    await expect(
      connect().journal.updateJournal({ id: 5 } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  // The input holds entries, and the error carries all of it.
  it("doesn't log the input of a call it refuses", async () => {
    await expect(
      connect().sync.push({ salt: "c2FsdA==", rows: ["secret"] } as any),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(consoleError).toHaveBeenCalled();
    expect(inspect(consoleError.mock.calls, { depth: 10 })).not.toContain(
      "secret",
    );
  });

  it("logs an unexpected error, and hides its message", async () => {
    const error = new Error("database is down");
    prismaMock.journal.findMany.mockRejectedValue(error);
    await expect(connect().journal.getTestJournals()).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "Internal server error",
    });
    expect(consoleError).toHaveBeenCalledWith(error);
  });

  it("looks the session up once per connection", async () => {
    const client = connect();
    await client.journal.getTestJournals();
    await client.journal.getTestJournals();
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  it("notes an old client once per connection", async () => {
    const client = connect();
    await client.journal.getJournals({ ts: 0 });
    await client.journal.getJournals({ ts: 0 });
    expect(consoleLog.mock.calls).toEqual([
      ["Old client: journal.getJournals"],
    ]);

    await connect().journal.getJournals({ ts: 0 });
    expect(consoleLog).toHaveBeenCalledTimes(2);
  });

  it("notes an old client that is refused", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    await expect(
      connect().journal.getJournals({ ts: 0 }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(consoleLog).toHaveBeenCalledTimes(1);
  });

  // They call these too, so neither tells an old client from a current one.
  it("doesn't note what current clients call", async () => {
    const client = connect();
    await client.journal.getTestJournals();
    // Refused, which is noted no more than if it was carried out.
    await client.user.setSalt({} as any).catch(() => {});
    await client.sync.pull({} as any).catch(() => {});
    expect(consoleLog).not.toHaveBeenCalled();
  });
});

describe("/trpc", () => {
  // Not typed: the old client had the types of a router that is gone.
  function connect(): any {
    const client = createWSClient({
      url: `${url}/trpc`,
      WebSocket: WebSocket as any,
    });
    closeClients.push(() => client.close());
    return createTRPCProxyClient<any>({ links: [wsLink({ client })] });
  }

  it("saves an old client's entry", async () => {
    const created = await connect().journal.createJournal.mutate({
      ciphertext: Buffer.from("text"),
      iv: Buffer.from("iv"),
    });
    expect(created).toEqual({ id: expect.any(String) });
  });

  it("sends an old client its entries", async () => {
    const entry = await activeEntry();
    prismaMock.journal.findMany.mockResolvedValue([
      { ...entry, ciphertext: Buffer.from([1, 2]) },
    ]);
    const { journals } = await connect().journal.getJournals.query({ ts: 0 });
    expect(journals).toMatchObject([
      {
        id: entry.id,
        ciphertext: { type: "Buffer", data: [1, 2] },
        createdAt: entry.createdAt.toISOString(),
      },
    ]);
  });

  it("gives an old client the same errors", async () => {
    const { id } = await activeEntry();
    await expect(
      connect().journal.updateJournalStatus.mutate({ id, status: "DELETED" })
    ).rejects.toMatchObject({
      message: "Cannot delete active journal",
      data: { code: "BAD_REQUEST" },
    });
  });

  it("lets an old client recover if the session can't be loaded at first", async () => {
    vi.mocked(getSession).mockRejectedValueOnce(new Error("database is down"));
    const client = connect();
    await vi.waitFor(
      () => client.journal.getTestJournals.query(),
      { timeout: 4000, interval: 100 }
    );
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("notes an old client once per connection", async () => {
    const client = connect();
    await client.journal.getJournals.query({ ts: 0 });
    await client.journal.getJournals.query({ ts: 0 });
    expect(consoleLog.mock.calls).toEqual([["Old client: /trpc"]]);
  });

  it("rejects an old client that isn't signed in", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    await expect(
      connect().journal.getJournals.query({ ts: 0 })
    ).rejects.toMatchObject({ data: { code: "UNAUTHORIZED" } });
  });
});

it("refuses other paths", async () => {
  const websocket = new WebSocket(`${url}/other`);
  await expect(
    new Promise((resolve, reject) => {
      websocket.on("open", resolve);
      websocket.on("error", reject);
    })
  ).rejects.toThrow();
});
