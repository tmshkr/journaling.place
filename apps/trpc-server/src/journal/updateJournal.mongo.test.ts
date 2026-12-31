import { Binary } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";
import type { JournalDocument } from "../sync/documents.ts";

const { users, journals, createUser, insertNumberedJournal, createClient } =
  createMongoTest();

/** An entry last written a while ago, and a way to save to it. */
async function entry(fields: Partial<JournalDocument>) {
  const user = await createUser();
  const before = await insertNumberedJournal(user._id, {
    updatedAt: new Date(2026, 0, 1),
    ...fields,
  });
  return {
    user,
    before,
    save: (afterAuthorize?: () => Promise<unknown>) =>
      createClient(user, afterAuthorize).journal.updateJournal({
        id: before._id.toString(),
        ciphertext: Buffer.from("text").toJSON(),
        iv: Buffer.from("iv").toJSON(),
      }),
    after: async () => (await journals.findOne({ _id: before._id }))!,
  };
}

const text = (journal: JournalDocument) =>
  journal.ciphertext && Buffer.from(journal.ciphertext.buffer).toString();

describe("updateJournal", () => {
  it.each(["ACTIVE", "TRASHED"] as const)(
    "saves an entry that is %s",
    async (status) => {
      const { before, save, after } = await entry({
        status,
        version: 3,
        contentId: "before",
      });

      await save();

      const saved = await after();
      expect(text(saved)).toBe("text");
      expect(saved).toMatchObject({
        version: 4,
        syncSeq: 1,
        stampedIv: saved.iv,
        stampedStatus: status,
      });
      expect(saved.contentId).not.toBe("before");
      expect(saved.updatedAt.getTime()).toBeGreaterThan(
        before.updatedAt.getTime(),
      );

      await save();

      expect(await after()).toMatchObject({ version: 5, syncSeq: 2 });
    },
  );

  // The new password couldn't decrypt an entry saved with the old key.
  it("doesn't save if the password changes after the call is authorized", async () => {
    const { user, before, save, after } = await entry({});

    await expect(
      save(() =>
        users.updateOne(
          { _id: user._id },
          { $set: { salt: new Binary(Buffer.from([9])) } },
        ),
      ),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    expect(await after()).toEqual(before);
  });

  it("doesn't put text back into a deleted entry", async () => {
    const { before, save, after } = await entry({
      status: "DELETED",
      ciphertext: null,
      iv: null,
    });

    await expect(save()).rejects.toThrow();

    expect(await after()).toEqual(before);
  });

  it("doesn't save another user's entry", async () => {
    const { before, after } = await entry({});
    const other = await createUser();

    await expect(
      createClient(other).journal.updateJournal({
        id: before._id.toString(),
        ciphertext: Buffer.from("text").toJSON(),
        iv: Buffer.from("iv").toJSON(),
      }),
    ).rejects.toThrow();

    expect(await after()).toEqual(before);
  });
});
