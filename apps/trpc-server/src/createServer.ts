import { createServer as createHttpServer, type Server } from "node:http";
import { onError, ORPCError, ValidationError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/ws";
import { WebSocketServer } from "ws";
import { createContext } from "./context.ts";
import { appRouter } from "./router.ts";

/** The API, over WebSockets at /orpc. */
export function createServer(): Server {
  const server = createOrpcServer();
  const httpServer = createHttpServer((_req, res) => {
    res.writeHead(426).end();
  });
  httpServer.on("upgrade", (req, socket, head) => {
    if (req.url?.split("?")[0] !== "/orpc") {
      socket.destroy();
      return;
    }
    server.handleUpgrade(req, socket, head, (ws) =>
      server.emit("connection", ws, req)
    );
  });
  return httpServer;
}

function createOrpcServer() {
  const handler = new RPCHandler(appRouter, {
    interceptors: [onError(logError)],
  });
  const server = new WebSocketServer({ noServer: true });
  server.on("connection", (ws, req) => {
    // Without a listener, a broken connection would stop the server.
    ws.on("error", console.error);
    // Right away, because calls that arrive before this are lost.
    const context = createContext(req.headers.cookie);
    handler.upgrade(ws, { context });
    // The client reconnects, which looks the session up again. If this
    // connection stayed open, every call on it would fail.
    context.session.catch(() => ws.close(1011, "Couldn't load the session"));
  });
  return server;
}

// The error of refused input carries all of it, such as the entries of a push,
// which are never logged. Its data only says what is wrong.
function logError(error: unknown) {
  if (error instanceof ORPCError && error.cause instanceof ValidationError) {
    console.error(error.message, error.data);
  } else {
    console.error(error);
  }
}
