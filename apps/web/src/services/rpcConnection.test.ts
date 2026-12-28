import type { AddressInfo } from "node:net";
import { createORPCClient } from "@orpc/client";
import { os, type RouterClient } from "@orpc/server";
import { RPCHandler } from "@orpc/server/ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { connect } from "./rpcConnection";

const saved = vi.fn();
let finishSlowCall = () => {};
const router = {
  slow: os.handler(
    () =>
      new Promise<string>((resolve) => {
        finishSlowCall = () => resolve("finished");
        saved();
      })
  ),
  echo: os.handler(({ input }) => input as unknown),
  // Reaches the server, but never gets a reply.
  save: os.handler(() => {
    saved();
    return new Promise(() => {});
  }),
};

let server: WebSocketServer;
let port: number;
let connection: ReturnType<typeof connect>;
let client: RouterClient<typeof router>;

async function startServer(onPort = 0) {
  const handler = new RPCHandler(router);
  server = new WebSocketServer({ port: onPort });
  server.on("connection", (ws) => void handler.upgrade(ws));
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
}

async function stopServer() {
  server.clients.forEach((ws) => ws.terminate());
  await new Promise((resolve) => server.close(resolve));
}

// Long enough for the browser's side to notice, and to be between attempts.
const noticeDisconnection = () =>
  new Promise((resolve) => setTimeout(resolve, 100));

beforeEach(async () => {
  saved.mockClear();
  await startServer();
  connection = connect(`ws://localhost:${port}`);
  client = createORPCClient(connection.link);
});

afterEach(async () => {
  connection.close();
  await stopServer();
});

describe("connect", () => {
  it("makes calls", async () => {
    await connection.opened;
    await expect(client.echo("hello")).resolves.toBe("hello");
  });

  it("sends a call made while disconnected once it reconnects", async () => {
    await connection.opened;
    await stopServer();
    await noticeDisconnection();

    const reply = client.echo("saved offline");
    await startServer(port);

    await expect(reply).resolves.toBe("saved offline");
  });

  // Sending it again could create an entry twice.
  it("fails a call that was under way when the connection dropped", async () => {
    const outcome = client.save().then(
      () => "answered",
      () => "failed"
    );
    await vi.waitFor(() => expect(saved).toHaveBeenCalled());

    await stopServer();
    await startServer(port);

    await expect(outcome).resolves.toBe("failed");
    await client.echo("reconnected");
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("doesn't send a waiting call that was given up", async () => {
    await connection.opened;
    await stopServer();
    await noticeDisconnection();

    const giveUp = new AbortController();
    const reply = client.save(undefined, { signal: giveUp.signal });
    giveUp.abort();
    await expect(reply).rejects.toThrow();

    await startServer(port);
    await client.echo("reconnected");
    expect(saved).not.toHaveBeenCalled();
  });

  it("doesn't send a call that was given up before it was made", async () => {
    await connection.opened;
    const signal = AbortSignal.abort();
    await expect(client.save(undefined, { signal })).rejects.toThrow();
    await client.echo("sent");
    expect(saved).not.toHaveBeenCalled();
  });

  it("fails a waiting call when it is closed for good", async () => {
    await connection.opened;
    await stopServer();
    await noticeDisconnection();

    const reply = client.echo("never sent");
    connection.close();

    await expect(reply).rejects.toThrow("The connection was closed");
    await startServer(port);
  });

  it("lets a call that was already sent finish before closing", async () => {
    const reply = client.slow();
    await vi.waitFor(() => expect(saved).toHaveBeenCalled());
    connection.close();
    await noticeDisconnection();
    finishSlowCall();

    await expect(reply).resolves.toBe("finished");
    await vi.waitFor(() => expect(server.clients.size).toBe(0));
  });

  it("fails a call made after it is closed", async () => {
    connection.close();
    await expect(client.echo("too late")).rejects.toThrow(
      "The connection was closed"
    );
  });
});
