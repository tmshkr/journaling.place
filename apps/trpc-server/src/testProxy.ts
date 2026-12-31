import { type AddressInfo, connect, createServer, type Socket } from "node:net";

/** What a test does with one connection to Postgres. */
export interface ProxiedConnection {
  /** Stops passing on anything, without closing it, as a dead network does. */
  freeze(): void;
  /** Breaks it off, as a crash does. */
  cut(): void;
}

/**
 * Stands between a client and the database at `url`, to break their connection.
 * For tests only.
 *
 * @param options.onConnect - Called with the number of each new connection, from
 *   1. It's refused if this returns false, and waits while it's a promise.
 * @param options.onReply - Called after a reply was passed on to the client.
 */
export async function createProxy({
  url,
  onConnect = () => true,
  onReply = () => {},
}: {
  url: string;
  onConnect?: (attempt: number) => boolean | Promise<boolean>;
  onReply?: (reply: {
    attempt: number;
    text: string;
    connection: ProxiedConnection;
  }) => void;
}) {
  const target = new URL(url);
  const connections: ProxiedConnection[] = [];
  const sockets = new Set<Socket>();

  const server = createServer(async (client) => {
    let frozen = false;
    let database: Socket | undefined;
    const connection = {
      freeze: () => (frozen = true),
      cut() {
        client.resetAndDestroy();
        database?.destroy();
      },
    };
    const attempt = connections.push(connection);
    track(client);
    client.pause();
    if (!(await onConnect(attempt))) return connection.cut();

    const upstream = connect(Number(target.port), target.hostname);
    database = track(upstream);
    client.on("data", (data) => frozen || upstream.write(data));
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => frozen || client.end());
    upstream.on("data", (data) => {
      if (frozen) return;
      client.write(data, () =>
        onReply({ attempt, text: data.toString("latin1"), connection }),
      );
    });
    client.resume();
  });

  function track(socket: Socket) {
    sockets.add(socket);
    // Without a listener, a connection that was cut would stop the test.
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    return socket;
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const proxied = new URL(url);
  proxied.hostname = "127.0.0.1";
  proxied.port = String((server.address() as AddressInfo).port);

  return {
    url: proxied.href,
    /** Every connection so far, in order. */
    connections,
    close() {
      server.close();
      sockets.forEach((socket) => socket.destroy());
    },
  };
}
