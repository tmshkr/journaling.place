import { ORPCError, os } from "@orpc/server";
import type { User } from "common/prisma/generated/client.ts";
import type { Context } from "./context.ts";
import { hasCurrentSalt, type Session } from "./session.ts";

export const publicProcedure = os.$context<Context>();

/**
 * Lets through a signed-in user whose salt is the one they connected with.
 */
export const authorizedProcedure = publicProcedure.use(
  async ({ context, next }) => {
    const user = await authorizeWithSalt(context);
    // Not in a try block: it also throws the errors of the procedure itself.
    return next({ context: { user } });
  }
);

/**
 * Lets through any signed-in user, even on a connection from before a password
 * change. Only for the sync procedures, which have to tell such a client that
 * its key is stale: a writer checks the client's own salt in its transaction.
 * UNAUTHORIZED from here only means that there is no valid session.
 */
export const sessionProcedure = publicProcedure.use(
  async ({ context, next }) => {
    const found = await findSessionUser(context);
    if (!found) throw new ORPCError("UNAUTHORIZED");

    return next({ context: { user: found.user } });
  }
);

/** The connection's session and its user, or null if it has none. */
async function findSessionUser({
  session,
  prisma,
}: Context): Promise<{ session: Session; user: User } | null> {
  const currentSession = await session;
  if (!currentSession) return null;

  const user = await prisma.user.findUnique({
    where: { id: currentSession.userId },
  });
  return user && { session: currentSession, user };
}

// Unlike sessionProcedure, this answers a failure to look the user up with
// UNAUTHORIZED too.
async function authorizeWithSalt(context: Context): Promise<User> {
  try {
    const found = await findSessionUser(context);
    if (!found) throw new Error("No session");
    if (!hasCurrentSalt(found.session, found.user)) throw new Error("Bad salt");

    return found.user;
  } catch (error) {
    console.error(error);
    throw new ORPCError("UNAUTHORIZED");
  }
}
