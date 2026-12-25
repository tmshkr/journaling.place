import { prisma } from "common/prisma/client.ts";
import { mongoClient } from "common/mongo/client.ts";
import { getSession } from "./session.ts";

import type { inferAsyncReturnType } from "@trpc/server";
import type { CreateHTTPContextOptions } from "@trpc/server/adapters/standalone";
import type { CreateWSSContextFnOptions } from "@trpc/server/adapters/ws";

export async function createContext(
  opts: CreateHTTPContextOptions | CreateWSSContextFnOptions
) {
  const session = await getSession(opts.req.headers.cookie);
  return { session, prisma, mongoClient };
}

export type Context = inferAsyncReturnType<typeof createContext>;
