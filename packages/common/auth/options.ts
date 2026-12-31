import type { BetterAuthOptions } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createId } from "../ids.ts";
import type { PrismaClient } from "../prisma/generated/client.ts";

const DAY = 24 * 60 * 60;

/**
 * The Better Auth settings that the web app, which signs users in, and the
 * API server, which only reads their sessions, have to agree on. The secret
 * and URL come from BETTER_AUTH_SECRET and BETTER_AUTH_URL, and must be the
 * same for both too: they decide how the session cookie is signed and named.
 * https://www.better-auth.com/docs/reference/options
 */
export function sharedAuthOptions(prisma: PrismaClient) {
  return {
    database: prismaAdapter(prisma, { provider: "postgresql" }),
    session: {
      expiresIn: 30 * DAY,
    },
    advanced: {
      database: { generateId: createId },
    },
  } satisfies BetterAuthOptions;
}
