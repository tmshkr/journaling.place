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

const onChange = vi.fn();

beforeEach(async () => {
  saved.mockClear();
  onChange.mockClear();
  vi.stubGlobal("window", new EventTarget());
  await startServer();
  connection = connect(`ws://localhost:${port}`, { onChange });
  client = createORPCClient(connection.link);
});

afterEach(async () => {
  connection.close();
  await stopServer();
  vi.unstubAllGlobals();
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

  it("tells when it connects, and when it loses the connection", async () => {
    await connection.opened;
    expect(onChange.mock.calls).toEqual([[true]]);
    await stopServer();
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(false));
    await startServer(port);
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(true));
  });

  // The old socket still looks open, as it does after losing a phone signal.
  it("counts as disconnected on `offline`, and opens a new socket on `online`", async () => {
    await connection.opened;
    const [oldSocket] = server.clients;

    window.dispatchEvent(new Event("offline"));
    expect(onChange).toHaveBeenLastCalledWith(false);
    const reply = client.echo("written offline");
    await noticeDisconnection();
    expect(server.clients).toContain(oldSocket);

    window.dispatchEvent(new Event("online"));
    await expect(reply).resolves.toBe("written offline");
    expect(onChange).toHaveBeenLastCalledWith(true);
    await vi.waitFor(() => expect(server.clients.size).toBe(1));
    expect(server.clients).not.toContain(oldSocket);
  });

  it("fails a call that was under way when the browser is online again", async () => {
    const outcome = client.save().then(
      () => "answered",
      () => "failed"
    );
    await vi.waitFor(() => expect(saved).toHaveBeenCalled());
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    await expect(outcome).resolves.toBe("failed");
  });

  // On a slow connection, closing takes as long as the server's answer to it.
  it("fails a call that was under way when the browser is online before the old socket has closed", async () => {
    const sockets: WebSocket[] = [];
    const Original = globalThis.WebSocket;
    vi.stubGlobal(
      "WebSocket",
      class extends Original {
        constructor(url: string) {
          super(url);
          sockets.push(this);
        }
      }
    );
    connection.close();
    connection = connect(`ws://localhost:${port}`, { onChange });
    client = createORPCClient(connection.link);
    const outcome = client.save().then(
      () => "answered",
      () => "failed"
    );
    await vi.waitFor(() => expect(saved).toHaveBeenCalled());
    onChange.mockClear();

    sockets[0].close();
    expect(sockets[0].readyState).toBe(Original.CLOSING);
    window.dispatchEvent(new Event("online"));

    await client.echo("reconnected");
    expect(onChange.mock.calls).toEqual([[false], [true]]);
    await expect(
      Promise.race([outcome, noticeDisconnection().then(() => "hangs")])
    ).resolves.toBe("failed");
  });

  it("doesn't wait for the next attempt when the browser is online again", async () => {
    await connection.opened;
    await stopServer();
    // Long enough for a few attempts to fail.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    window.dispatchEvent(new Event("offline"));
    await startServer(port);

    const startedAt = Date.now();
    const reply = client.echo("back");
    window.dispatchEvent(new Event("online"));
    await expect(reply).resolves.toBe("back");
    expect(Date.now() - startedAt).toBeLessThan(200);
  });

  it("ignores the browser's events once it's closed", async () => {
    await connection.opened;
    connection.close();
    await vi.waitFor(() => expect(server.clients.size).toBe(0));
    onChange.mockClear();
    window.dispatchEvent(new Event("online"));
    await noticeDisconnection();
    expect(server.clients.size).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
  });
});
