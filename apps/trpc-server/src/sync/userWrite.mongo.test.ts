import { ORPCError } from "@orpc/server";
import { Binary, ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createMongoTest } from "../mongoTest.ts";
import type { JournalDocument } from "./documents.ts";
import { stamped } from "./numbering.ts";
import { stampJournals } from "./stamp.ts";
import { userWrite, type UserTransaction } from "./userWrite.ts";

const {
  mongoClient,
  users,
  journals,
  createUser,
  insertJournal,
  createClient,
} = createMongoTest();

const salt = Buffer.from([1, 2, 3]);
const key = { salt: salt.toString("base64") };
const createSaltedUser = () => createUser({ salt: new Binary(salt) });

async function insertOne({
  journals,
  session,
  user,
  nextSeq,
}: UserTransaction) {
  await journals.insertOne(
    stamped({
      _id: new ObjectId(),
      authorId: user._id,
      status: "ACTIVE" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
      syncSeq: nextSeq(),
    }),
    { session },
  );
}

async function numbers(authorId: ObjectId) {
  const entries = await journals.find({ authorId }).toArray();
  return entries.map((entry) => entry.syncSeq!).sort((a, b) => a - b);
}

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

const syncSeqOf = async (userId: ObjectId) =>
  (await users.findOne({ _id: userId }))!.syncSeq;

describe("userWrite", () => {
  it("numbers 20 simultaneous writes without gaps or repeats", async () => {
    const user = await createSaltedUser();
    const userId = user._id.toString();

    await Promise.all(
      upTo(20).map(() => userWrite(mongoClient, userId, key, insertOne)),
    );

    expect(await numbers(user._id)).toEqual(upTo(20));
    expect(await syncSeqOf(user._id)).toBe(20);
  });

  it("never shows a number before every lower one", async () => {
    const user = await createSaltedUser();
    const userId = user._id.toString();
    let writing = true;
    const writes = Promise.all(
      upTo(20).map(() => userWrite(mongoClient, userId, key, insertOne)),
    ).finally(() => (writing = false));

    const reads: number[][] = [];
    while (writing) reads.push(await numbers(user._id));
    await writes;

    expect(reads.length).toBeGreaterThan(1);
    for (const read of reads) expect(read).toEqual(upTo(read.length));
  });

  it("saves the last of the numbers one write takes", async () => {
    const user = await createSaltedUser();
    const userId = user._id.toString();

    await userWrite(mongoClient, userId, key, async (tx) => {
      await insertOne(tx);
      await insertOne(tx);
    });
    await userWrite(mongoClient, userId, key, async () => {});

    expect(await numbers(user._id)).toEqual([1, 2]);
    expect(await syncSeqOf(user._id)).toBe(2);
  });

  it("returns what the callback returns", async () => {
    const user = await createSaltedUser();
    await expect(
      userWrite(mongoClient, user._id.toString(), key, async () => "done"),
    ).resolves.toBe("done");
  });

  it.each([
    ["isn't the user's current one", new Binary(Buffer.from([9]))],
    ["was never set", undefined],
  ])("refuses a salt that %s", async (_, current) => {
    const user = await createUser(current ? { salt: current } : {});
    const write = vi.fn(insertOne);

    const result = userWrite(mongoClient, user._id.toString(), key, write);

    await expect(result).rejects.toBeInstanceOf(ORPCError);
    await expect(result).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });
    expect(write).not.toHaveBeenCalled();
    expect(await syncSeqOf(user._id)).toBeUndefined();
  });

  it.each([
    ["changed", salt, new Binary(Buffer.from([9]))],
    ["was set", null, new Binary(salt)],
    ["was removed", salt, undefined],
  ])(
    "refuses a legacy writer if the salt %s since it was authorized",
    async (_, legacySalt, current) => {
      const user = await createUser(current ? { salt: current } : {});

      await expect(
        userWrite(mongoClient, user._id.toString(), { legacySalt }, insertOne),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(await numbers(user._id)).toEqual([]);
    },
  );

  it("lets a legacy writer through when there is no salt on either side", async () => {
    const user = await createUser();

    await userWrite(
      mongoClient,
      user._id.toString(),
      { legacySalt: null },
      insertOne,
    );

    expect(await numbers(user._id)).toEqual([1]);
  });

  it("lets a legacy writer through until legacyWritesBlocked is set", async () => {
    const user = await createSaltedUser();
    const userId = user._id.toString();

    await userWrite(mongoClient, userId, { legacySalt: salt }, insertOne);
    await users.updateOne(
      { _id: user._id },
      { $set: { legacyWritesBlocked: true } },
    );

    await expect(
      userWrite(mongoClient, userId, { legacySalt: salt }, insertOne),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await numbers(user._id)).toEqual([1]);
  });

  it("writes nothing when the callback throws", async () => {
    const user = await createSaltedUser();

    await expect(
      userWrite(mongoClient, user._id.toString(), key, async (tx) => {
        await insertOne(tx);
        throw new Error("no");
      }),
    ).rejects.toThrow("no");

    expect(await numbers(user._id)).toEqual([]);
    expect(await syncSeqOf(user._id)).toBeUndefined();
  });
});

// Every write numbers these first, so that it can't write over a change that
// no device has been told about.
describe("an entry that older code changed", () => {
  const newText = () => ({
    ciphertext: new Binary(Buffer.from("older code")),
    iv: new Binary(Buffer.from("another iv")),
  });

  /** A numbered entry, then written to as older code would. */
  async function changedEntry(change: Partial<JournalDocument>) {
    const user = await createSaltedUser();
    const { _id } = await insertJournal(user._id);
    await stampJournals(mongoClient, user._id.toString());
    const find = async () => (await journals.findOne({ _id }))!;
    const numbered = await find();
    await journals.updateOne({ _id }, { $set: change });
    return { client: createClient(user), id: _id.toString(), numbered, find };
  }

  it("gets a new contentId when its status is then updated", async () => {
    const { client, id, numbered, find } = await changedEntry(newText());

    await client.journal.updateJournalStatus({ id, status: "TRASHED" });

    const entry = await find();
    expect(entry.contentId).not.toBe(numbered.contentId);
    // Once for the older change, once for this one.
    expect(entry.version).toBe(numbered.version! + 2);
  });

  it("gets a new contentId when the password is then changed", async () => {
    const { client, id, numbered, find } = await changedEntry(newText());

    await client.user.updatePassword({
      salt: Buffer.from([4]).toJSON(),
      journals: [
        {
          id,
          ciphertext: Buffer.from("text").toJSON(),
          iv: Buffer.from("iv").toJSON(),
        },
      ],
    });

    expect((await find()).contentId).not.toBe(numbered.contentId);
  });

  it("gets a trashedAt when its text is then updated", async () => {
    const updatedAt = new Date(2026, 0, 2);
    const { client, id, find } = await changedEntry({
      status: "TRASHED",
      updatedAt,
    });

    await client.journal.updateJournal({
      id,
      ciphertext: Buffer.from("text").toJSON(),
      iv: Buffer.from("iv").toJSON(),
    });

    expect((await find()).trashedAt).toEqual(updatedAt);
  });
});
