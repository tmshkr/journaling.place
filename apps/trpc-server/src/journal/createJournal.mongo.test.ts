import { Binary, ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const { users, journals, createUser, insertJournal, createClient } =
  createMongoTest();

const input = {
  ciphertext: Buffer.from("text").toJSON(),
  iv: Buffer.from("iv").toJSON(),
};

describe("createJournal", () => {
  it("saves a numbered entry, with the types Prisma uses", async () => {
    const user = await createUser();
    const promptId = new ObjectId();

    const { id } = await createClient(user).journal.createJournal({
      ...input,
      promptId: promptId.toString(),
    });

    const entry = await journals.findOne({ _id: new ObjectId(id) });
    expect(entry).toEqual({
      _id: new ObjectId(id),
      authorId: user._id,
      promptId,
      ciphertext: new Binary(Buffer.from("text")),
      iv: new Binary(Buffer.from("iv")),
      stampedIv: new Binary(Buffer.from("iv")),
      status: "ACTIVE",
      stampedStatus: "ACTIVE",
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
      version: 1,
      syncSeq: 1,
      contentId: expect.any(String),
      writtenAt: expect.any(Date),
    });
    expect((await users.findOne({ _id: user._id }))!.syncSeq).toBe(1);
  });

  // getJournals reads with Prisma, which has to cope with both.
  it("is listed with the entries from before, without the stamped fields", async () => {
    const user = await createUser();
    const old = await insertJournal(user._id);
    const client = createClient(user);

    const { id } = await client.journal.createJournal(input);

    const { journals: sent } = await client.journal.getJournals({});
    expect(sent.map((entry) => entry.id)).toEqual([id, old._id.toString()]);
    for (const entry of sent) {
      expect(entry).not.toHaveProperty("stampedIv");
      expect(entry).not.toHaveProperty("stampedStatus");
    }
  });
});
