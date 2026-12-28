import { createRouterClient } from "@orpc/server";
import { mongoMock } from "common/mongo/mock.ts";
import { prismaMock } from "common/prisma/mock.ts";
import { appRouter } from "./router.ts";
import type { Session } from "./session.ts";

/** Calls the procedures directly, with mocked databases. For tests only. */
export function createTestClient(session: Session | null) {
  return createRouterClient(appRouter, {
    context: {
      session: Promise.resolve(session),
      prisma: prismaMock,
      mongoClient: mongoMock,
    },
  });
}
