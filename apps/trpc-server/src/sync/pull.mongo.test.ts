import { syncEntrySchema } from "common/sync/schemas.ts";
import { Binary, Collection, FindCursor, ObjectId } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const {
  mongoClient,
  users,
  journals,
  createUser,
  insertJournal,
  createClient,
} = createMongoTest();

const salt = Buffer.from([1, 2, 3]);

async function account() {
  const user = await createUser({ salt: new Binary(salt) });
  const client = createClient(user);
  const pull = (after = 0, limit = 20) => client.sync.pull({ after, limit });
  return { user, client, pull };
}

const syncSeqOf = async (userId: ObjectId) =>
  (await users.findOne({ _id: userId }))!.syncSeq;

const ids = (entries: { id: string }[]) => entries.map(({ id }) => id);

/**
 * Runs `write` between pull's two reads: as soon as it has read the user or
 * the entries, whichever comes first.
 */
function betweenReads(write: () => Promise<unknown>) {
  let written = false;
  async function after<T>(collection: string, read: Promise<T>) {
    const result = await read;
    if (!written && ["User", "Journal"].includes(collection)) {
      written = true;
      await write();
    }
    return result;
  }

  // pull reads the user with findOne, and the entries with toArray.
  const { findOne } = Collection.prototype;
  vi.spyOn(Collection.prototype, "findOne").mockImplementation(function (
    this: Collection,
    ...args: any[]
  ) {
    const read = findOne.apply(this, args as Parameters<typeof findOne>);
    // Only the user, because stampJournals looks for an entry this way first.
    return this.collectionName === "User"
      ? after(this.collectionName, read)
      : read;
  });
  const { toArray } = FindCursor.prototype;
  vi.spyOn(FindCursor.prototype, "toArray").mockImplementation(function (
    this: FindCursor,
  ) {
    return after(this.namespace.collection!, toArray.call(this));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sync.pull", () => {
  it("returns 50 entries with equal updatedAt in three pages, each exactly once", async () => {
    const { user, pull } = await account();
    const updatedAt = new Date(2026, 0, 1);
    const entries = Array.from({ length: 50 }, () => ({
      _id: new ObjectId(),
      authorId: user._id,
      ciphertext: new Binary(Buffer.from("text")),
      iv: new Binary(Buffer.alloc(12)),
      status: "ACTIVE" as const,
      createdAt: updatedAt,
      updatedAt,
    }));
    await journals.insertMany(entries);

    const first = await pull();
    const second = await pull(first.checkpoint);
    const third = await pull(second.checkpoint);

    const pages = [first, second, third].map((page) => ids(page.entries));
    expect(pages.map((page) => page.length)).toEqual([20, 20, 10]);
    expect([first, second, third].map(({ isLast }) => isLast)).toEqual([
      false,
      false,
      true,
    ]);
    expect(pages.flat().sort()).toEqual(
      entries.map(({ _id }) => _id.toString()).sort(),
    );
    expect((await pull(third.checkpoint)).entries).toEqual([]);
  });

  it("returns an entry written between two pages, and ends with the user's syncSeq as checkpoint", async () => {
    const { user, client, pull } = await account();
    await Promise.all([1, 2, 3].map(() => insertJournal(user._id)));
    const first = await pull(0, 2);

    const written = await client.journal.createJournal({
      ciphertext: Buffer.from("text").toJSON(),
      iv: Buffer.from("iv").toJSON(),
    });
    const second = await pull(first.checkpoint);

    expect(first.checkpoint).toBe(2);
    expect(ids(second.entries)).toContain(written.id);
    expect(second.entries).toHaveLength(2);
    expect(second.checkpoint).toBe(await syncSeqOf(user._id));
  });

  // Otherwise the checkpoint could pass an entry that the page doesn't have.
  it("reads the user and the entries as they were at one moment", async () => {
    const { user, client, pull } = await account();
    const before = await insertJournal(user._id);
    // Numbered now, or the write below would run while pull's numbering holds
    // the user, and wait for it forever.
    await pull();
    let written = "";
    betweenReads(async () => {
      ({ id: written } = await client.journal.createJournal({
        ciphertext: Buffer.from("text").toJSON(),
        iv: Buffer.from("iv").toJSON(),
      }));
    });

    const page = await pull();

    expect(written).not.toBe("");
    expect(ids(page.entries)).toEqual([before._id.toString()]);
    expect(page.checkpoint).toBe(1);
    expect(ids((await pull(page.checkpoint)).entries)).toEqual([written]);
  });

  it("returns an entry as it is sent, with the user's salt and the prompt", async () => {
    const { user, pull } = await account();
    const promptId = new ObjectId();
    await mongoClient
      .db()
      .collection("Prompt")
      .insertOne({ _id: promptId, text: "What happened today?" });
    const trashedAt = new Date(2026, 0, 2);
    const entry = await insertJournal(user._id, {
      status: "TRASHED",
      promptId,
      trashedAt,
    });

    const page = await pull();

    expect(page).toEqual({
      salt: salt.toString("base64"),
      checkpoint: 1,
      isLast: true,
      entries: [
        {
          id: entry._id.toString(),
          contentId: expect.any(String),
          status: "TRASHED",
          ciphertext: Buffer.from(entry.ciphertext!.buffer).toString("base64"),
          iv: Buffer.from(entry.iv!.buffer).toString("base64"),
          salt: salt.toString("base64"),
          prompt: { id: promptId.toString(), text: "What happened today?" },
          version: 1,
          trashedAt: trashedAt.toISOString(),
          createdAt: entry.createdAt.toISOString(),
          updatedAt: entry.updatedAt.toISOString(),
        },
      ],
    });
  });

  it("sends an empty salt for a user who has none", async () => {
    const user = await createUser();
    await insertJournal(user._id);

    const page = await createClient(user).sync.pull({ after: 0, limit: 20 });

    expect(page.salt).toBeNull();
    expect(syncEntrySchema.parse(page.entries[0]).salt).toBe("");
  });

  it("includes deleted entries, without ciphertext, iv or prompt", async () => {
    const { user, pull } = await account();
    // Older code deletes by nulling the text, and leaves the prompt.
    const promptId = new ObjectId();
    await mongoClient
      .db()
      .collection("Prompt")
      .insertOne({ _id: promptId, text: "What did you dream?" });
    await insertJournal(user._id, {
      status: "DELETED",
      ciphertext: null,
      iv: null,
      promptId,
    });

    const { entries } = await pull();

    expect(entries).toMatchObject([
      { status: "DELETED", ciphertext: null, iv: null, prompt: null },
    ]);
  });

  it("returns an entry that has no text, though it isn't deleted", async () => {
    const { user, pull } = await account();
    await insertJournal(user._id, { ciphertext: null, iv: null });

    const { entries } = await pull();

    expect(entries).toMatchObject([
      { status: "ACTIVE", ciphertext: null, iv: null },
    ]);
  });

  it("numbers entries that older code wrote, then returns them", async () => {
    const { user, pull } = await account();
    const entry = await insertJournal(user._id);
    const first = await pull();

    const iv = new Binary(Buffer.alloc(12, 1));
    await journals.updateOne({ _id: entry._id }, { $set: { iv } });
    const second = await pull(first.checkpoint);

    expect(ids(first.entries)).toEqual([entry._id.toString()]);
    expect(second.entries).toMatchObject([
      { id: entry._id.toString(), iv: Buffer.alloc(12, 1).toString("base64") },
    ]);
    expect(second.entries[0].contentId).not.toBe(first.entries[0].contentId);
  });

  it("starts over for a checkpoint from before the database was restored", async () => {
    const { user, pull } = await account();
    const entries = await Promise.all(
      [1, 2, 3].map(() => insertJournal(user._id)),
    );
    const { checkpoint } = await pull();

    const page = await pull(checkpoint + 1, 2);
    expect(page.entries).toHaveLength(2);
    expect(page.checkpoint).toBe(2);
    expect(page.isLast).toBe(false);
    const rest = await pull(page.checkpoint, 2);
    expect(ids([...page.entries, ...rest.entries]).sort()).toEqual(
      ids(entries.map(({ _id }) => ({ id: _id.toString() }))).sort(),
    );
    // One that is up to date still gets nothing.
    expect((await pull(checkpoint)).entries).toEqual([]);
  });

  // The commands in "After restoring a backup" in pulumi/README.md.
  it("returns every entry once the numbers were raised after a restore", async () => {
    const { user, pull } = await account();
    await Promise.all([1, 2].map(() => insertJournal(user._id)));
    const before = await pull();
    // What a device had pulled that saw more writes than the backup has.
    const checkpoint = before.checkpoint + 500;

    await users.updateMany({}, { $inc: { syncSeq: 1_000_000 } });
    await journals.updateMany({}, { $unset: { syncSeq: "" } });

    const { entries } = await pull(checkpoint);
    const contentIds = (page: typeof before) =>
      page.entries.map(({ id, contentId }) => `${id}:${contentId}`).sort();
    // The texts are the same, so no edit made offline conflicts with them.
    expect(contentIds({ ...before, entries })).toEqual(contentIds(before));
    expect(await syncSeqOf(user._id)).toBeGreaterThan(1_000_000);
  });

  it("never returns another user's entries", async () => {
    const { user, pull } = await account();
    const other = await createUser();
    const mine = await insertJournal(user._id);
    await insertJournal(other._id);

    expect(ids((await pull()).entries)).toEqual([mine._id.toString()]);
  });

  // Each can have 22 MiB of base64, and Node can't make a longer string than
  // 512 MiB of the reply.
  it("returns at most 20 entries at a time", async () => {
    const { pull } = await account();

    await expect(pull(0, 21)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
