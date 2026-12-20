import { User } from "@prisma/client";
import { appRouter } from "../router";
import { prismaMock } from "common/prisma/mock";
import { mongoMock } from "common/mongo/mock";

describe("getTestJournal", () => {
  it("returns the user's most recently updated, non-deleted journal", async () => {
    const testUser: User = await prismaMock.user.create({
      data: { email: "test@journaling.place" },
    });
    const caller = appRouter.createCaller({
      token: { sub: testUser.id, user: { salt: { data: null } } },
      prisma: prismaMock,
      mongoClient: mongoMock,
    } as any);
    prismaMock.journal.findFirst.mockResolvedValue(null);

    await caller.journal.getTestJournal();

    expect(prismaMock.journal.findFirst).toHaveBeenCalledWith({
      where: {
        authorId: testUser.id,
        status: { in: ["ACTIVE", "TRASHED"] },
      },
      orderBy: { updatedAt: "desc" },
    });
  });
});
