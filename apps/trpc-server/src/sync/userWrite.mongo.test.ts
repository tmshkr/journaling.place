import { ORPCError } from "@orpc/server";
import { Binary, ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createMongoTest } from "../mongoTest.ts";
import { userWrite, type UserTransaction } from "./userWrite.ts";

const { mongoClient, users, journals, createUser } = createMongoTest();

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
    {
      _id: new ObjectId(),
      authorId: user._id,
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
      syncSeq: nextSeq(),
    },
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
