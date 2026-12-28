import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { RouterClient } from "@orpc/server";
import { JournalStatus, type User } from "@prisma/client";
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

let server: Server;
let url: string;
let user: User;
let consoleError: ReturnType<typeof vi.spyOn>;
const closeClients: (() => void)[] = [];

beforeEach(async () => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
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

  it("rejects a client whose session can't be loaded", async () => {
    vi.mocked(getSession).mockRejectedValue(new Error("database is down"));
    await expect(connect().journal.getTestJournals()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("rejects invalid input", async () => {
    await expect(
      connect().journal.updateJournal({ id: 5 } as any)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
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
