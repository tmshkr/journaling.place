import { createORPCClient } from "@orpc/client";
import type { RouterClient } from "@orpc/server";
import type { AppRouter } from "trpc-server/src/router";
import { connect } from "src/services/rpcConnection";

// Connects as the page loads. Pages rendered on the server don't call the API.
let connection = typeof window === "undefined" ? null : connect(getUrl());

/** Calls the API, over whichever connection is current. */
export const rpc: RouterClient<AppRouter> = createORPCClient({
  call(path, input, options) {
    if (!connection) throw new Error("The API is only for the browser");
    return connection.link.call(path, input, options);
  },
});

/**
 * Reconnects, so that the server loads the session again. Resolves once the new
 * connection is open.
 */
export async function resetRpc() {
  connection?.close();
  connection = connect(getUrl());
  await connection.opened;
}

function getUrl() {
  const origin = window.location.origin
    .replace("http", "ws")
    .replace(":3000", ":3333");
  return `${origin}/orpc`;
}
