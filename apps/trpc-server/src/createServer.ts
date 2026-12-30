import { createServer as createHttpServer, type Server } from "node:http";
import { onError, ORPCError, ValidationError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/ws";
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import { WebSocketServer } from "ws";
import { createContext } from "./context.ts";
import { legacyRouter } from "./legacyTrpc.ts";
import { isOldProcedure, noteOldClient } from "./oldClients.ts";
import { appRouter } from "./router.ts";

/** The API, over WebSockets at /orpc, and at /trpc for old clients. */
export function createServer(): Server {
  const servers: Record<string, WebSocketServer> = {
    "/orpc": createOrpcServer(),
    "/trpc": createLegacyServer(),
  };

  const httpServer = createHttpServer((_req, res) => {
    res.writeHead(426).end();
  });
  httpServer.on("upgrade", (req, socket, head) => {
    const path = req.url?.split("?")[0] ?? "";
    const server = Object.hasOwn(servers, path) ? servers[path] : undefined;
    if (!server) {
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
    clientInterceptors: [
      ({ context, path, next }) => {
        const procedure = path.join(".");
        // Each connection has one context.
        if (isOldProcedure(procedure)) noteOldClient(context, procedure);
        return next();
      },
    ],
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

function createLegacyServer() {
  const server = new WebSocketServer({ noServer: true });
  server.on("connection", (ws) => noteOldClient(ws, "/trpc"));
  applyWSSHandler({
    // tRPC has the CommonJS types of the same class.
    wss: server as any,
    router: legacyRouter,
    createContext: async ({ req }) => {
      const context = createContext(req.headers.cookie);
      // tRPC closes the connection if this fails, and the client reconnects.
      await context.session;
      return context;
    },
  });
  return server;
}
