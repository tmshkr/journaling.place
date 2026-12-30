import type { PrismaClient } from "../prisma/generated/client.ts";
import type { BetterAuthOptions } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";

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
    database: prismaAdapter(prisma, { provider: "mongodb" }),
    user: {
      // User.emailVerified holds NextAuth's dates, not a boolean.
      fields: { emailVerified: "isEmailVerified" },
    },
    session: {
      expiresIn: 30 * DAY,
    },
    advanced: {
      // MongoDB creates the ids, as ObjectIds.
      database: { generateId: false },
    },
  } satisfies BetterAuthOptions;
}
