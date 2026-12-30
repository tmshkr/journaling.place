import { beforeAll, describe, expect, it } from "vitest";
import type { User } from "common/prisma/generated/client.ts";
import { prismaMock } from "common/prisma/mock.ts";
import { createTestClient } from "../testClient.ts";
import { TEST_JOURNAL_COUNT } from "./getTestJournals.ts";

let testUser: User;
let client: ReturnType<typeof createTestClient>;

beforeAll(async () => {
  testUser = await prismaMock.user.create({
    data: { email: "test@journaling.place" },
  });
  client = createTestClient({ userId: testUser.id, salt: null });
});

describe("getTestJournals", () => {
  it("returns the user's most recently updated, non-deleted journals", async () => {
    prismaMock.journal.findMany.mockResolvedValue([]);

    await client.journal.getTestJournals();

    expect(prismaMock.journal.findMany).toHaveBeenCalledWith({
      where: {
        authorId: testUser.id,
        status: { in: ["ACTIVE", "TRASHED"] },
      },
      orderBy: { updatedAt: "desc" },
      take: TEST_JOURNAL_COUNT,
    });
  });

  it("sends bytes as JSON", async () => {
    const journal = await prismaMock.journal.create({
      data: { authorId: testUser.id, ciphertext: Buffer.from([1, 2]) },
    });
    prismaMock.journal.findMany.mockResolvedValue([journal]);

    await expect(client.journal.getTestJournals()).resolves.toMatchObject([
      { ciphertext: { type: "Buffer", data: [1, 2] }, iv: null },
    ]);
  });
});
