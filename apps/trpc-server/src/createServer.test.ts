import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { RouterClient } from "@orpc/server";
import type { User } from "common/prisma/generated/client.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createServer } from "./createServer.ts";
import type { AppRouter } from "./router.ts";
import { getSession } from "./session.ts";

const { prisma, createUser } = await vi.hoisted(async () => {
  const { createPgliteTest } = await import("common/prisma/pgliteTest.ts");
  return createPgliteTest();
});

vi.mock("common/prisma/client.ts", () => ({ prisma }));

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

let server: Server;
let url: string;
let user: User;
let consoleError: ReturnType<typeof vi.spyOn>;
const closeClients: (() => void)[] = [];

beforeEach(async () => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  user = await createUser();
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
      connect().user.setSalt({ salt: 5 } as any)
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
    vi.spyOn(prisma.journal, "findMany").mockRejectedValueOnce(error);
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
});

it.each([
  // Which tabs from before the move to oRPC still try.
  "/trpc",
  "/other",
])("refuses a connection to %s", async (path) => {
  const websocket = new WebSocket(`${url}${path}`);
  await expect(
    new Promise((resolve, reject) => {
      websocket.on("open", resolve);
      websocket.on("error", reject);
    })
  ).rejects.toThrow();
});
