import { createRouterClient } from "@orpc/server";
import { mockDeep } from "vitest-mock-extended";
import { appRouter } from "./router.ts";
import type { Context } from "./context.ts";
import type { Session } from "./session.ts";
import type { Signals } from "./sync/signals.ts";

/** Calls the procedures directly. For tests only. */
export function createTestClient(
  session: Session | null,
  {
    prisma,
    signals = mockDeep<Signals>(),
  }: Pick<Context, "prisma"> & Partial<Pick<Context, "signals">>,
) {
  return createRouterClient(appRouter, {
    context: {
      session: Promise.resolve(session),
      prisma,
      signals,
    },
  });
}
