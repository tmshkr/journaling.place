import { randomBytes } from "node:crypto";
import { Binary, type ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";
import { stampJournals } from "./stamp.ts";

const { mongoClient, users, journals, createUser, insertJournal } =
  createMongoTest();

const stamp = (userId: ObjectId) =>
  stampJournals(mongoClient, userId.toString());

const find = async (id: ObjectId) => (await journals.findOne({ _id: id }))!;

const syncSeqOf = async (userId: ObjectId) =>
  (await users.findOne({ _id: userId }))!.syncSeq;

/** A user with one entry that has been numbered. */
async function numberedEntry() {
  const user = await createUser();
  const { _id } = await insertJournal(user._id);
  await stamp(user._id);
  return { user, entry: await find(_id) };
}

describe("stampJournals", () => {
  it("numbers entries that have no number, oldest updatedAt first", async () => {
    const user = await createUser();
    const [newest, oldest, middle] = await Promise.all(
      [3, 1, 2].map((day) =>
        insertJournal(user._id, { updatedAt: new Date(2026, 0, day) }),
      ),
    );

    await stamp(user._id);

    const entries = await Promise.all(
      [oldest, middle, newest].map(({ _id }) => find(_id)),
    );
    expect(entries.map((entry) => entry.syncSeq)).toEqual([1, 2, 3]);
    expect(await syncSeqOf(user._id)).toBe(3);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        version: 1,
        contentId: expect.any(String),
        stampedIv: entry.iv,
        stampedStatus: "ACTIVE",
      });
    }
    expect(entries[0].updatedAt).toEqual(oldest.updatedAt);
  });

  it("renumbers an entry whose iv changed since, with a new contentId and version + 1", async () => {
    const { user, entry } = await numberedEntry();
    const iv = new Binary(randomBytes(12));
    await journals.updateOne({ _id: entry._id }, { $set: { iv } });

    await stamp(user._id);

    const renumbered = await find(entry._id);
    expect(renumbered).toMatchObject({
      syncSeq: entry.syncSeq! + 1,
      version: entry.version! + 1,
      stampedIv: iv,
    });
    expect(renumbered.contentId).not.toBe(entry.contentId);
  });

  it("renumbers an entry whose status changed since, keeping its contentId", async () => {
    const { user, entry } = await numberedEntry();
    await journals.updateOne(
      { _id: entry._id },
      { $set: { status: "TRASHED" } },
    );

    await stamp(user._id);

    expect(await find(entry._id)).toMatchObject({
      syncSeq: entry.syncSeq! + 1,
      version: entry.version! + 1,
      contentId: entry.contentId,
      stampedStatus: "TRASHED",
    });
  });

  // Older code deletes by setting these to null.
  it("numbers an entry that older code deleted, once", async () => {
    const { user, entry } = await numberedEntry();
    await journals.updateOne(
      { _id: entry._id },
      { $set: { status: "DELETED", ciphertext: null, iv: null } },
    );

    await stamp(user._id);
    const deleted = await find(entry._id);
    await stamp(user._id);

    expect(deleted.syncSeq).toBe(entry.syncSeq! + 1);
    expect(deleted).not.toHaveProperty("stampedIv");
    expect(await find(entry._id)).toEqual(deleted);
  });

  // Older code doesn't keep trashedAt.
  it.each([
    ["unsets trashedAt on an entry that was restored", "ACTIVE", undefined],
    ["sets trashedAt on an entry that was trashed", "TRASHED", "updatedAt"],
  ] as const)("%s", async (_, status, expected) => {
    const user = await createUser();
    const before = await insertJournal(user._id, {
      status,
      updatedAt: new Date(2026, 0, 2),
      ...(status === "ACTIVE" && { trashedAt: new Date(2026, 0, 1) }),
    });

    await stamp(user._id);

    expect((await find(before._id)).trashedAt).toEqual(
      expected && before.updatedAt,
    );
  });

  it("keeps the trashedAt of a trashed entry", async () => {
    const user = await createUser();
    const trashedAt = new Date(2026, 0, 1);
    const { _id } = await insertJournal(user._id, {
      status: "TRASHED",
      trashedAt,
    });

    await stamp(user._id);

    expect((await find(_id)).trashedAt).toEqual(trashedAt);
  });

  it("leaves numbered entries alone", async () => {
    const { user, entry } = await numberedEntry();

    await stamp(user._id);

    expect(await find(entry._id)).toEqual(entry);
    expect(await syncSeqOf(user._id)).toBe(1);
  });

  // Blocking is for writes; older code's entries still need a number.
  it("numbers entries after legacyWritesBlocked is set", async () => {
    const user = await createUser({ legacyWritesBlocked: true });
    const { _id } = await insertJournal(user._id);

    await stamp(user._id);

    expect((await find(_id)).syncSeq).toBe(1);
  });

  it("doesn't touch another user's entries", async () => {
    const user = await createUser();
    const other = await createUser();
    await insertJournal(user._id);
    const theirs = await insertJournal(other._id);

    await stamp(user._id);

    expect(await find(theirs._id)).toEqual(theirs);
    expect(await syncSeqOf(other._id)).toBeUndefined();
  });
});
