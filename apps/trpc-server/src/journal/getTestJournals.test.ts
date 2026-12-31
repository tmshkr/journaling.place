import { createPgliteTest } from "common/prisma/pgliteTest.ts";
import { describe, expect, it } from "vitest";
import { createTestClient } from "../testClient.ts";
import { TEST_JOURNAL_COUNT } from "./getTestJournals.ts";

const { prisma, createUser, insertJournal } = createPgliteTest();

async function account() {
  const { id } = await createUser();
  const client = createTestClient({ userId: id, salt: null }, { prisma });
  return { id, get: () => client.journal.getTestJournals() };
}

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

describe("getTestJournals", () => {
  it("returns the user's most recently updated, non-deleted journals", async () => {
    const [user, other] = [await account(), await account()];
    const added: string[] = [];
    for (const n of [3, 1, 6, 4, 2, 5]) {
      const status = n % 2 ? "ACTIVE" : "TRASHED";
      const entry = { updatedAt: day(n), status } as const;
      added[n] = (await insertJournal(user.id, entry)).id;
    }
    await insertJournal(user.id, { updatedAt: day(7), status: "DELETED" });
    await insertJournal(other.id, { updatedAt: day(8) });

    const ids = (await user.get()).map(({ id }) => id);

    expect(ids).toEqual([6, 5, 4, 3, 2].map((n) => added[n]));
    expect(ids).toHaveLength(TEST_JOURNAL_COUNT);
  });

  it("sends bytes as JSON", async () => {
    const { id, get } = await account();
    await insertJournal(id, {
      ciphertext: new Uint8Array([1, 2]),
      iv: new Uint8Array([3]),
    });

    await expect(get()).resolves.toMatchObject([
      {
        ciphertext: { type: "Buffer", data: [1, 2] },
        iv: { type: "Buffer", data: [3] },
      },
    ]);
  });
});
