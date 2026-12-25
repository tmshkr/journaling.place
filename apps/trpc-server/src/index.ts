import { initTRPC, TRPCError } from "@trpc/server";
import type { Context } from "./context.ts";
import { hasCurrentSalt } from "./session.ts";

const t = initTRPC.context<Context>().create();

export const publicProcedure = t.procedure;
export const router = t.router;
export const middleware = t.middleware;

export const authorizedProcedure = publicProcedure.use(
  middleware(async (opts) => {
    try {
      const { ctx } = opts;
      const { session, prisma } = ctx;
      if (!session) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "No session" });
      }
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: session.userId },
      });

      if (!hasCurrentSalt(session, user)) {
        throw new TRPCError({ code: "UNAUTHORIZED", message: "Bad salt" });
      }

      return opts.next({
        ctx: {
          user,
        },
      });
    } catch (error) {
      console.error(error);
      throw new TRPCError({
        code: "UNAUTHORIZED",
      });
    }
  })
);
