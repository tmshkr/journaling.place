import { RPCLink } from "@orpc/client/websocket";
import { WebSocket as ReconnectingWebSocket } from "partysocket";

const MIN_DELAY = 500;
const MAX_DELAY = 10_000;
/** A connection that lasted this long wasn't just another failed attempt. */
const STABLE_AFTER = 5000;

interface ConnectOptions {
  /**
   * Called with whether calls can be sent: when it connects, and each time that
   * it loses the connection or fails to connect.
   */
  onChange?(connected: boolean): void;
}

/**
 * A connection to the API that reconnects by itself. A call made while it's
 * down waits until it's back. One that was already sent fails instead, because
 * the server may have carried it out. One that's aborted while it waits is
 * never sent.
 *
 * When the browser goes offline, the socket can go on looking open for minutes.
 * So this counts as disconnected at once, and uses a new socket as soon as the
 * browser is online again.
 */
export function connect(url: string, { onChange }: ConnectOptions = {}) {
  let failures = 0;
  let openedAt = 0;
  let delay = 0;
  let endDelay = () => {};

  // It waits here and not by itself, because that couldn't be cut short.
  const waitToConnect = () =>
    new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve(url), delay);
      endDelay = () => {
        clearTimeout(timer);
        resolve(url);
      };
    });

  const socket = new ReconnectingWebSocket(waitToConnect, undefined, {
    minReconnectionDelay: 0,
    maxReconnectionDelay: 0,
    connectionTimeout: 10_000,
  });

  const closed = new AbortController();
  let sentCalls = 0;
  let isUp = false;
  const waitingCalls = new Set<() => void>();

  function setUp(up: boolean) {
    isUp = up;
    if (closed.signal.aborted) return;
    if (up) waitingCalls.forEach((send) => send());
    onChange?.(up);
  }

  socket.addEventListener("open", () => {
    openedAt = Date.now();
    setUp(true);
  });
  socket.addEventListener("close", () => {
    if (isUp && Date.now() - openedAt > STABLE_AFTER) failures = 0;
    delay = Math.min(MIN_DELAY * 1.3 ** failures++, MAX_DELAY);
    setUp(false);
  });

  const goOffline = () => setUp(false);
  function goOnline() {
    const isClosing = socket.readyState === socket.CLOSING;
    // The old one may be dead without the browser having noticed.
    socket.reconnect();
    // It stops listening to one that is still closing, so nothing would hear
    // that this closed, and calls that were under way would never end.
    if (isClosing) socket.dispatchEvent(new Event("close"));
    failures = 0;
    delay = 0;
    endDelay();
  }
  window.addEventListener("offline", goOffline);
  window.addEventListener("online", goOnline);

  function closeIfDone() {
    if (closed.signal.aborted && sentCalls === 0) socket.close();
  }

  /** Rejects if the connection is closed, or the call given up, before that. */
  function waitUntilOpen(givenUp?: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const stopWaiting = () => {
        waitingCalls.delete(succeed);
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
      if (isUp) return resolve();

      waitingCalls.add(succeed);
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
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
      closed.abort();
      closeIfDone();
    },
  };
}
