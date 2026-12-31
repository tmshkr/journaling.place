import { createORPCClient } from "@orpc/client";
import type { RouterClient } from "@orpc/server";
import type { AppRouter } from "trpc-server/src/router";
import { connect } from "src/services/rpcConnection";

type ConnectionListener = (connected: boolean) => void;
const listeners = new Set<ConnectionListener>();
// Until the first attempt to connect has failed.
let isConnected = true;

function noteConnection(connected: boolean) {
  if (connected === isConnected) return;
  isConnected = connected;
  listeners.forEach((listener) => listener(connected));
}

// Connects as the page loads. Pages rendered on the server don't call the API.
let connection = typeof window === "undefined" ? null : openConnection();

/** Calls the API, over whichever connection is current. */
export const rpc: RouterClient<AppRouter> = createORPCClient({
  call(path, input, options) {
    if (!connection) throw new Error("There is no connection to the API");
    return connection.link.call(path, input, options);
  },
});

/**
 * Calls the listener with whether there is a connection to the API, now and
 * each time that changes.
 *
 * @returns A function that removes the listener.
 */
export function onConnectionChange(listener: ConnectionListener) {
  listeners.add(listener);
  listener(isConnected);
  return () => void listeners.delete(listener);
}

/**
 * Reconnects, so that the server loads the session again. Resolves once the new
 * connection is open.
 */
export async function resetRpc() {
  connection?.close();
  connection = openConnection();
  await connection.opened;
}

/** Closes the connection. Calls fail until resetRpc() is called. */
export function closeRpc() {
  connection?.close();
  connection = null;
  noteConnection(false);
}

function openConnection() {
  const origin = window.location.origin
    .replace("http", "ws")
    .replace(":3000", ":3333");
  return connect(`${origin}/orpc`, { onChange: noteConnection });
}
