import { ORPCError, os } from "@orpc/server";
import type { User } from "@prisma/client";
import type { Context } from "./context.ts";
import { hasCurrentSalt } from "./session.ts";

export const publicProcedure = os.$context<Context>();

export const authorizedProcedure = publicProcedure.use(
  async ({ context, next }) => {
    const user = await authorize(context);
    // Not in a try block: it also throws the errors of the procedure itself.
    return next({ context: { user } });
  }
);

async function authorize({ session, prisma }: Context): Promise<User> {
  try {
    const currentSession = await session;
    if (!currentSession) throw new Error("No session");

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: currentSession.userId },
    });
    if (!hasCurrentSalt(currentSession, user)) throw new Error("Bad salt");

    return user;
  } catch (error) {
    console.error(error);
    throw new ORPCError("UNAUTHORIZED");
  }
}
