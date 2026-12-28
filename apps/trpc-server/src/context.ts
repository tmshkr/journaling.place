import type { PrismaClient } from "@prisma/client";
import type { MongoClient } from "mongodb";
import { prisma } from "common/prisma/client.ts";
import { mongoClient } from "common/mongo/client.ts";
import { getSession, type Session } from "./session.ts";

export interface Context {
  /**
   * Whose connection it is. A promise, because the server has to listen for
   * calls as soon as a client connects, before the session is loaded.
   */
  session: Promise<Session | null>;
  prisma: PrismaClient;
  mongoClient: MongoClient;
}

/** What every call on one connection gets. */
export function createContext(cookie?: string): Context {
  const session = getSession(cookie);
  // Each call handles a failed lookup itself. Without this, one that fails on
  // a connection with no calls would stop the server.
  session.catch(() => {});
  return { session, prisma, mongoClient };
}
