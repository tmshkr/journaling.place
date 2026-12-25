if (process.env.NODE_ENV === "development") {
  require("dotenv").config({ path: "../../.env" });
}

import { prisma } from "common/prisma/client";
import { mongoClient } from "common/mongo/client";
import { getSession } from "./session";

import { inferAsyncReturnType } from "@trpc/server";
import { CreateHTTPContextOptions } from "@trpc/server/adapters/standalone";
import { CreateWSSContextFnOptions } from "@trpc/server/adapters/ws";

export async function createContext(
  opts: CreateHTTPContextOptions | CreateWSSContextFnOptions
) {
  const session = await getSession(opts.req.headers.cookie);
  return { session, prisma, mongoClient };
}

export type Context = inferAsyncReturnType<typeof createContext>;
