import { User } from "@prisma/client";
import { appRouter } from "../router";
import { prismaMock } from "common/prisma/mock";
import { mongoMock } from "common/mongo/mock";
import { TEST_JOURNAL_COUNT } from "./getTestJournals";

describe("getTestJournals", () => {
  it("returns the user's most recently updated, non-deleted journals", async () => {
    const testUser: User = await prismaMock.user.create({
      data: { email: "test@journaling.place" },
    });
    const caller = appRouter.createCaller({
      token: { sub: testUser.id, user: { salt: { data: null } } },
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
