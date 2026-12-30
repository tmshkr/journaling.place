import { describe, expect, it } from "vitest";
import { createPostgresTest } from "../apps/trpc-server/src/postgresTest.ts";
import { renumberEntries } from "./renumber-entries.mjs";

const { prisma, createUser, insertJournal, createClient } =
  createPostgresTest();

const salt = new Uint8Array([1, 2, 3]);

/** An account with entries, whose ids are in the order they were written. */
async function account(entryCount: number) {
  const { id: userId } = await createUser({ salt });
  const ids: string[] = [];
  for (let i = 0; i < entryCount; i++) {
    ids.push((await insertJournal(userId)).id);
  }
  return { userId, ids };
}

const latestOf = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id } })).syncSeq;

const inOrder = (authorId: string) =>
  prisma.journal.findMany({
    where: { authorId },
    orderBy: { syncSeq: "asc" },
    select: { id: true, syncSeq: true },
  });

describe("renumberEntries", () => {
  it("gives every entry a new number, above any old one, in the old order", async () => {
    const one = await account(3);
    const other = await account(5);

    await renumberEntries({ prisma, raiseBy: 1000 });

    expect(await inOrder(one.userId)).toEqual(
      one.ids.map((id, i) => ({ id, syncSeq: 1001 + i })),
    );
    expect(await latestOf(one.userId)).toBe(1003);
    expect((await inOrder(other.userId)).map(({ id }) => id)).toEqual(
      other.ids,
    );
    expect(await latestOf(other.userId)).toBe(1005);
  });

  it("can give an entry a number that another one had", async () => {
    const { userId, ids } = await account(4);
    const before = await latestOf(userId);

    await renumberEntries({ prisma, raiseBy: 1 });

    expect((await inOrder(userId)).map(({ id }) => id)).toEqual(ids);
    expect(await latestOf(userId)).toBe(before + 1);
  });

  it("makes a device with a checkpoint from before the restore pull everything", async () => {
    const { userId, ids } = await account(3);
    // What the device got before the restore. The backup has lower numbers, and
    // new writes have passed the device's since.
    const after = (await latestOf(userId)) + 2;
    await renumberEntries({ prisma, raiseBy: 1_000_000 });
    for (let i = 0; i < 4; i++) ids.push((await insertJournal(userId)).id);

    const client = createClient({ id: userId, salt });
    const { entries, checkpoint } = await client.sync.pull({
      after,
      limit: 20,
    });

    expect(entries.map(({ id }) => id)).toEqual(ids);
    expect(checkpoint).toBe(await latestOf(userId));
  });

  it.each([0, -5, 1.5, NaN])("refuses to raise by %s", async (raiseBy) => {
    const { userId } = await account(1);
    await expect(renumberEntries({ prisma, raiseBy })).rejects.toThrow(
      "whole number",
    );
    expect(await latestOf(userId)).toBe(1);
  });
});
