import { createServer as createHttpServer, type Server } from "node:http";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/ws";
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import { WebSocketServer } from "ws";
import { createContext } from "./context.ts";
import { legacyRouter } from "./legacyTrpc.ts";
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
    interceptors: [onError((error) => console.error(error))],
  });
  const server = new WebSocketServer({ noServer: true });
  server.on("connection", (ws, req) => {
    // Without a listener, a broken connection would stop the server.
    ws.on("error", console.error);
    // Right away, because calls that arrive before this are lost.
    handler.upgrade(ws, { context: createContext(req.headers.cookie) });
  });
  return server;
}

function createLegacyServer() {
  const server = new WebSocketServer({ noServer: true });
  applyWSSHandler({
    // tRPC has the CommonJS types of the same class.
    wss: server as any,
    router: legacyRouter,
    createContext: ({ req }) => createContext(req.headers.cookie),
  });
  return server;
}
