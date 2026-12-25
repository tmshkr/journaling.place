import { describe, expect, it } from "vitest";
import type { User } from "@prisma/client";
import { appRouter } from "../router.ts";
import { prismaMock } from "common/prisma/mock.ts";
import { mongoMock } from "common/mongo/mock.ts";
import { TEST_JOURNAL_COUNT } from "./getTestJournals.ts";

describe("getTestJournals", () => {
  it("returns the user's most recently updated, non-deleted journals", async () => {
    const testUser: User = await prismaMock.user.create({
      data: { email: "test@journaling.place" },
    });
    const caller = appRouter.createCaller({
      session: { userId: testUser.id, salt: null },
      prisma: prismaMock,
      mongoClient: mongoMock,
    } as any);
    prismaMock.journal.findMany.mockResolvedValue([]);

    await caller.journal.getTestJournals();

    expect(prismaMock.journal.findMany).toHaveBeenCalledWith({
      where: {
        authorId: testUser.id,
        status: { in: ["ACTIVE", "TRASHED"] },
      },
      orderBy: { updatedAt: "desc" },
      take: TEST_JOURNAL_COUNT,
    });
  });
});
