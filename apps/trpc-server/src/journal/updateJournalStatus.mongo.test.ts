import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";
import type { JournalDocument } from "../sync/userWrite.ts";

const { journals, createUser, insertNumberedJournal, createClient } = createMongoTest();

async function entry(fields: Partial<JournalDocument>) {
  const user = await createUser();
  const before = await insertNumberedJournal(user._id, fields);
  const id = before._id.toString();
  return {
    before,
    move: (status: JournalDocument["status"]) =>
      createClient(user).journal.updateJournalStatus({ id, status }),
    after: async () => (await journals.findOne({ _id: before._id }))!,
  };
}

describe("updateJournalStatus", () => {
  it("should not allow a journal to be updated when it is DELETED", async () => {
    const { before, move, after } = await entry({ status: "DELETED" });

    await expect(move("ACTIVE")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Cannot update deleted journal",
    });
    expect(await after()).toEqual(before);
  });

  it("should not allow a journal to be deleted when it is ACTIVE", async () => {
    const { before, move, after } = await entry({ status: "ACTIVE" });

    await expect(move("DELETED")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Cannot delete active journal",
    });
    expect(await after()).toEqual(before);
  });

  it("should be able to move an ACTIVE journal into TRASHED status", async () => {
    const { before, move, after } = await entry({
      status: "ACTIVE",
      version: 3,
      contentId: "same",
    });

    await expect(move("TRASHED")).resolves.toEqual({
      id: before._id.toString(),
      status: "TRASHED",
    });

    expect(await after()).toMatchObject({
      status: "TRASHED",
      stampedStatus: "TRASHED",
      stampedIv: before.iv,
      trashedAt: expect.any(Date),
      version: 4,
      syncSeq: 1,
      contentId: "same",
    });
  });

  it.each([
    ["keeps the first trashedAt of an entry trashed again", "TRASHED"],
    // Left by older code, which restores without unsetting it.
    ["replaces a trashedAt left on an active entry", "ACTIVE"],
  ] as const)("%s", async (_, status) => {
    const trashedAt = new Date(2026, 0, 1);
    const { move, after } = await entry({ status, trashedAt });

    await move("TRASHED");

    expect((await after()).trashedAt!.getTime() === trashedAt.getTime()).toBe(
      status === "TRASHED",
    );
  });

  it("unsets trashedAt when a journal is restored", async () => {
    const { move, after } = await entry({
      status: "TRASHED",
      trashedAt: new Date(),
    });

    await move("ACTIVE");

    const restored = await after();
    expect(restored).not.toHaveProperty("trashedAt");
    // It had none before, and needs one to be pulled.
    expect(restored.contentId).toEqual(expect.any(String));
  });

  it("should be able to move a TRASHED journal into DELETED status", async () => {
    const trashedAt = new Date(2026, 0, 1);
    const { before, move, after } = await entry({
      status: "ACTIVE",
      contentId: "same",
    });
    await move("TRASHED");
    await journals.updateOne(
      { _id: before._id },
      { $set: { trashedAt, promptId: before._id } },
    );

    await expect(move("DELETED")).resolves.toEqual({
      id: before._id.toString(),
      status: "DELETED",
    });

    const deleted = await after();
    for (const field of ["ciphertext", "iv", "stampedIv", "promptId"]) {
      expect(deleted).not.toHaveProperty(field);
    }
    expect(deleted).toMatchObject({
      status: "DELETED",
      stampedStatus: "DELETED",
      trashedAt,
      version: 2,
      syncSeq: 2,
      contentId: "same",
    });
  });
});
