// The oRPC procedures as tRPC ones, for tabs that were opened before the web
// app moved to oRPC. Delete this file, and /trpc, once none are left.
import { type AnyProcedure, call, ORPCError } from "@orpc/server";
import { initTRPC, TRPCError } from "@trpc/server";
import { z } from "zod";
import type { Context } from "./context.ts";
import { appRouter } from "./router.ts";

const t = initTRPC.context<Context>().create();
const { journal, user } = appRouter;

// The oRPC procedure checks the input.
const anyInput = t.procedure.input(z.any());

const query = (procedure: AnyProcedure) =>
  anyInput.query(({ ctx, input }) => run(procedure, input, ctx));

const mutation = (procedure: AnyProcedure) =>
  anyInput.mutation(({ ctx, input }) => run(procedure, input, ctx));

async function run(procedure: AnyProcedure, input: unknown, context: Context) {
  try {
    return await call(procedure, input, { context });
  } catch (error) {
    if (!(error instanceof ORPCError)) throw error;
    throw new TRPCError({
      // The codes our procedures use have the same names in both.
      code: error.code as TRPCError["code"],
      message: error.message,
      cause: error,
    });
  }
}

export const legacyRouter = t.router({
  journal: t.router({
    getJournals: query(journal.getJournals),
    getTestJournals: query(journal.getTestJournals),
    createJournal: mutation(journal.createJournal),
    updateJournal: mutation(journal.updateJournal),
    updateJournalStatus: mutation(journal.updateJournalStatus),
  }),
  user: t.router({
    updatePassword: mutation(user.updatePassword),
    setSalt: mutation(user.setSalt),
    updateNotifications: mutation(user.updateNotifications),
  }),
});
