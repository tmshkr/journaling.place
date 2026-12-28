import { RPCLink } from "@orpc/client/websocket";
import { WebSocket as ReconnectingWebSocket } from "partysocket";

/**
 * A connection to the API that reconnects by itself. A call made while it's
 * down waits until it's back. One that was already sent fails instead, because
 * the server may have carried it out. One that's aborted while it waits is
 * never sent.
 */
export function connect(url: string) {
  const socket = new ReconnectingWebSocket(url, undefined, {
    minReconnectionDelay: 500,
    maxReconnectionDelay: 10_000,
    connectionTimeout: 10_000,
  });

  const closed = new AbortController();
  let sentCalls = 0;

  function closeIfDone() {
    if (closed.signal.aborted && sentCalls === 0) socket.close();
  }

  /** Rejects if the connection is closed, or the call given up, before that. */
  function waitUntilOpen(givenUp?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const stopWaiting = () => {
        socket.removeEventListener("open", succeed);
        closed.signal.removeEventListener("abort", fail);
        givenUp?.removeEventListener("abort", giveUp);
      };
      const succeed = () => {
        stopWaiting();
        resolve();
      };
      const fail = () => {
        stopWaiting();
        reject(new Error("The connection was closed"));
      };
      const giveUp = () => {
        stopWaiting();
        reject(givenUp?.reason);
      };
      if (closed.signal.aborted) return fail();
      if (givenUp?.aborted) return giveUp();
      if (socket.readyState === socket.OPEN) return resolve();

      socket.addEventListener("open", succeed);
      closed.signal.addEventListener("abort", fail);
      givenUp?.addEventListener("abort", giveUp);
    });
  }

  const opened = waitUntilOpen();
  // Not everyone waits for it.
  opened.catch(() => {});

  const link = new RPCLink({
    websocket: socket as WebSocket,
    interceptors: [
      async ({ next, signal }) => {
        await waitUntilOpen(signal);
        sentCalls++;
        try {
          return await next();
        } finally {
          sentCalls--;
          closeIfDone();
        }
      },
    ],
  });

  return {
    link,
    /** Resolves the first time it connects. */
    opened,
    /**
     * Closes it for good, once the calls already sent are done. Those still
     * waiting for the connection fail.
     */
    close() {
      closed.abort();
      closeIfDone();
    },
  };
}
