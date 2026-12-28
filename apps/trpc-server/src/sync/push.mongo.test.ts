import {
  MAX_CIPHERTEXT_BYTES,
  type PushRow,
  type SyncEntry,
} from "common/sync/schemas.ts";
import { Binary, ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const {
  mongoClient,
  users,
  journals,
  createUser,
  insertJournal,
  createClient,
} = createMongoTest();

const salt = Buffer.from([1, 2, 3]).toString("base64");

async function account() {
  const user = await createUser({
    salt: new Binary(Buffer.from(salt, "base64")),
  });
  const client = createClient(user);
  const push = (...rows: PushRow[]) => client.sync.push({ salt, rows });
  const pull = async () =>
    (await client.sync.pull({ after: 0, limit: 100 })).entries;
  return { user, client, push, pull };
}

const base64 = (text: string) => Buffer.from(text).toString("base64");
const ivOf = (fill: number) => Buffer.alloc(12, fill).toString("base64");

/** A new entry, as a device makes it. */
function newEntry(fields: Partial<SyncEntry> = {}): SyncEntry {
  return {
    id: new ObjectId().toHexString(),
    contentId: "first",
    status: "ACTIVE",
    ciphertext: base64("text"),
    iv: ivOf(1),
    salt,
    prompt: null,
    version: 0,
    trashedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    ...fields,
  };
}

/** A change to an entry that the device knows as `from`. */
const change = (from: SyncEntry, fields: Partial<SyncEntry>): PushRow => ({
  entry: { ...from, ...fields },
  base: { contentId: from.contentId, status: from.status },
});

const create = (entry: SyncEntry): PushRow => ({ entry, base: null });

const deletion = {
  status: "DELETED" as const,
  ciphertext: null,
  iv: null,
  trashedAt: "2026-01-03T00:00:00.000Z",
};

const find = async (id: string) =>
  (await journals.findOne({ _id: new ObjectId(id) }))!;

const syncSeqOf = async (userId: ObjectId) =>
  (await users.findOne({ _id: userId }))!.syncSeq;

async function insertPrompt(text: string) {
  const _id = new ObjectId();
  await mongoClient.db().collection("Prompt").insertOne({ _id, text });
  return _id.toHexString();
}

describe("sync.push", () => {
  it("creates an entry with the id the client chose", async () => {
    const { user, push } = await account();
    const entry = newEntry();

    await expect(push(create(entry))).resolves.toEqual({ conflicts: [] });

    expect(await find(entry.id)).toEqual({
      _id: new ObjectId(entry.id),
      authorId: user._id,
      ciphertext: new Binary(Buffer.from("text")),
      iv: new Binary(Buffer.alloc(12, 1)),
      stampedIv: new Binary(Buffer.alloc(12, 1)),
      status: "ACTIVE",
      stampedStatus: "ACTIVE",
      createdAt: new Date(entry.createdAt),
      updatedAt: new Date(entry.updatedAt),
      version: 1,
      syncSeq: 1,
      contentId: "first",
      writtenAt: expect.any(Date),
    });
  });

  it("creates an entry that was trashed before it was ever pushed", async () => {
    const { push } = await account();
    const trashed = newEntry({
      status: "TRASHED",
      trashedAt: "2026-01-03T00:00:00.000Z",
    });
    const deleted = newEntry(deletion);

    await push(create(trashed), create(deleted));

    expect((await find(trashed.id)).trashedAt).toEqual(
      new Date(trashed.trashedAt!),
    );
    const tombstone = await find(deleted.id);
    expect(tombstone).toMatchObject({ status: "DELETED" });
    for (const field of ["ciphertext", "iv", "promptId"]) {
      expect(tombstone).not.toHaveProperty(field);
    }
  });

  it("takes the prompt's text from the database, and drops an unknown one", async () => {
    const { push, pull } = await account();
    const promptId = await insertPrompt("What made you laugh?");
    const known = newEntry({ prompt: { id: promptId, text: "not this" } });
    const unknown = newEntry({
      prompt: { id: new ObjectId().toHexString(), text: "nor this" },
    });

    await push(create(known), create(unknown));

    expect(await find(known.id)).toMatchObject({
      promptId: new ObjectId(promptId),
    });
    expect(await find(unknown.id)).not.toHaveProperty("promptId");
    const prompts = (await pull()).map(({ prompt }) => prompt);
    expect(prompts).toEqual([
      { id: promptId, text: "What made you laugh?" },
      null,
    ]);
  });

  it("saves an edit, keeping the prompt and the creation date", async () => {
    const { push } = await account();
    const promptId = await insertPrompt("Where did you go?");
    const entry = newEntry({ prompt: { id: promptId, text: "" } });
    await push(create(entry));

    await push(
      change(entry, {
        contentId: "second",
        ciphertext: base64("new text"),
        iv: ivOf(2),
        prompt: null,
        createdAt: "2025-01-01T00:00:00.000Z",
        updatedAt: "2026-01-05T00:00:00.000Z",
      }),
    );

    expect(await find(entry.id)).toMatchObject({
      contentId: "second",
      ciphertext: new Binary(Buffer.from("new text")),
      stampedIv: new Binary(Buffer.alloc(12, 2)),
      promptId: new ObjectId(promptId),
      createdAt: new Date(entry.createdAt),
      updatedAt: new Date("2026-01-05T00:00:00.000Z"),
      version: 2,
      syncSeq: 2,
    });
  });

  it("trashes and restores an entry", async () => {
    const { push } = await account();
    const entry = newEntry();
    await push(create(entry));
    const trashed = change(entry, {
      status: "TRASHED",
      trashedAt: "2026-01-03T00:00:00.000Z",
    });

    await push(trashed);
    const whileTrashed = await find(entry.id);
    await push(
      change(trashed.entry, { status: "ACTIVE", trashedAt: null }),
    );

    expect(whileTrashed).toMatchObject({
      status: "TRASHED",
      stampedStatus: "TRASHED",
      trashedAt: new Date("2026-01-03T00:00:00.000Z"),
    });
    const restored = await find(entry.id);
    expect(restored).toMatchObject({ status: "ACTIVE", version: 3 });
    expect(restored).not.toHaveProperty("trashedAt");
  });

  it("applies the same batch twice with one entry and no conflict", async () => {
    const { user, push } = await account();
    const entry = newEntry();
    await push(create(entry));
    const first = await find(entry.id);

    await expect(push(create(entry))).resolves.toEqual({ conflicts: [] });

    // A new number, so that the client pulls it and sees that it's synced.
    expect(await find(entry.id)).toEqual({
      ...first,
      syncSeq: first.syncSeq! + 1,
    });
    expect(await journals.countDocuments({ authorId: user._id })).toBe(1);
  });

  it("returns the current entry as a conflict and leaves it unchanged", async () => {
    const { push, pull } = await account();
    const entry = newEntry();
    await push(create(entry));
    await push(change(entry, { contentId: "theirs", iv: ivOf(2) }));
    const current = await find(entry.id);
    const [sent] = await pull();
    const other = newEntry();

    const { conflicts } = await push(
      change(entry, { contentId: "mine", iv: ivOf(3) }),
      create(other),
    );

    expect(conflicts).toEqual([sent]);
    expect(await find(entry.id)).toEqual(current);
    // The other rows are still applied.
    expect(await find(other.id)).toMatchObject({ contentId: "first" });
  });

  it("two devices pushing different edits of one entry at once: one wins, the other gets a conflict", async () => {
    const { push } = await account();
    const entry = newEntry();
    await push(create(entry));

    const results = await Promise.all(
      ["phone", "laptop"].map((contentId) =>
        push(change(entry, { contentId, iv: ivOf(2) })),
      ),
    );

    const conflicts = results.flatMap((result) => result.conflicts);
    expect(conflicts).toHaveLength(1);
    const winner = results[0].conflicts.length ? "laptop" : "phone";
    expect(conflicts[0].contentId).toBe(winner);
    expect(await find(entry.id)).toMatchObject({
      contentId: winner,
      version: 2,
    });
  });

  it("trash and delete made offline take two versions, and clear the text", async () => {
    const { push } = await account();
    const promptId = await insertPrompt("Who did you see?");
    const entry = newEntry({ prompt: { id: promptId, text: "" } });
    await push(create(entry));

    await expect(push(change(entry, deletion))).resolves.toEqual({
      conflicts: [],
    });

    const deleted = await find(entry.id);
    expect(deleted).toMatchObject({
      status: "DELETED",
      stampedStatus: "DELETED",
      trashedAt: new Date(deletion.trashedAt),
      version: 3,
    });
    for (const field of ["ciphertext", "iv", "stampedIv", "promptId"]) {
      expect(deleted).not.toHaveProperty(field);
    }
  });

  it("refuses the whole batch with STALE_KEY when the salt is old", async () => {
    const { user, client, push } = await account();
    const entry = newEntry();
    await push(create(entry));
    const before = await find(entry.id);
    const created = newEntry();

    await expect(
      client.sync.push({
        salt: base64("old salt"),
        rows: [create(created), change(entry, { contentId: "second" })],
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });

    expect(await find(created.id)).toBeNull();
    expect(await find(entry.id)).toEqual(before);
    expect(await syncSeqOf(user._id)).toBe(1);
  });

  it("refuses an id that belongs to another user", async () => {
    const { user, push } = await account();
    const other = await createUser();
    const theirs = await insertJournal(other._id);
    const mine = newEntry();

    await expect(
      push(create(mine), create(newEntry({ id: theirs._id.toString() }))),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      data: { id: theirs._id.toString() },
    });

    expect(await find(mine.id)).toBeNull();
    expect(await find(theirs._id.toString())).toEqual(theirs);
    expect(await syncSeqOf(user._id)).toBeUndefined();
  });

  // Old data has entries like these, which mustn't block a device's sync.
  it.each([
    ["no text", { ciphertext: null, iv: null }],
    ["an iv that isn't 12 bytes", { iv: new Binary(Buffer.alloc(16, 7)) }],
  ])("trashes and restores an old entry with %s", async (_, fields) => {
    const { user, push, pull } = await account();
    const inserted = await insertJournal(user._id, fields);
    const [old] = await pull();
    const trashed = change(old, {
      status: "TRASHED",
      trashedAt: "2026-01-03T00:00:00.000Z",
    });

    await expect(push(trashed)).resolves.toEqual({ conflicts: [] });
    const whileTrashed = await find(old.id);
    await expect(
      push(change(trashed.entry, { status: "ACTIVE", trashedAt: null })),
    ).resolves.toEqual({ conflicts: [] });

    expect(whileTrashed.status).toBe("TRASHED");
    const restored = await find(old.id);
    expect(restored.status).toBe("ACTIVE");
    expect(restored.ciphertext).toEqual(inserted.ciphertext);
    expect(restored.iv).toEqual(inserted.iv);
  });

  it.each([
    ["no text", { ciphertext: null, iv: null }],
    ["different text", { ciphertext: base64("other"), iv: ivOf(9) }],
  ])(
    "keeps the server's text on a change of status that sends %s",
    async (_, text) => {
      const { push } = await account();
      const entry = newEntry();
      await push(create(entry));
      const before = await find(entry.id);

      await push(
        change(entry, {
          ...text,
          status: "TRASHED",
          trashedAt: "2026-01-03T00:00:00.000Z",
        }),
      );

      expect(await find(entry.id)).toMatchObject({
        status: "TRASHED",
        ciphertext: before.ciphertext,
        iv: before.iv,
        stampedIv: before.iv,
      });
    },
  );

  it.each([
    ["without ciphertext", { ciphertext: null, iv: null }],
    ["with an iv that isn't 12 bytes", { iv: base64("short") }],
  ])("refuses new text %s, and writes nothing", async (_, text) => {
    const { user, push } = await account();
    const entry = newEntry();
    await push(create(entry));
    const before = await find(entry.id);
    const good = newEntry();
    const bad = newEntry(text);

    for (const row of [
      create(bad),
      change(entry, { ...text, contentId: "second" }),
    ]) {
      await expect(push(create(good), row)).rejects.toMatchObject({
        code: "BAD_REQUEST",
        data: { id: row.entry.id },
      });
    }

    expect(await find(good.id)).toBeNull();
    expect(await find(bad.id)).toBeNull();
    expect(await find(entry.id)).toEqual(before);
    expect(await syncSeqOf(user._id)).toBe(1);
  });

  it("refuses the whole batch with STALE_KEY when an entry has another salt", async () => {
    const { user, push } = await account();
    const good = newEntry();
    const bad = newEntry({ salt: base64("old salt") });

    await expect(push(create(good), create(bad))).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });

    expect(await find(good.id)).toBeNull();
    expect(await find(bad.id)).toBeNull();
    expect(await syncSeqOf(user._id)).toBeUndefined();
  });

  it("saves a large entry, and sends it back as it was", async () => {
    const { push, pull } = await account();
    const ciphertext = Buffer.alloc(6 * 1024 * 1024, "image").toString(
      "base64",
    );
    expect(ciphertext.length).toBe(8 * 1024 * 1024);

    await push(create(newEntry({ ciphertext })));

    const [saved] = await pull();
    // Not toEqual, which would print all of it on failure.
    expect(saved.ciphertext === ciphertext).toBe(true);
  });

  const ofBytes = (length: number) =>
    Buffer.alloc(length, "image").toString("base64");

  it("refuses text too large for the database, naming the entry", async () => {
    const { user, push } = await account();
    const good = newEntry();
    const large = newEntry({
      ciphertext: ofBytes(MAX_CIPHERTEXT_BYTES + 1),
    });

    await expect(push(create(good), create(large))).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
      data: { reason: "TOO_LARGE", id: large.id },
    });

    expect(await find(good.id)).toBeNull();
    expect(await find(large.id)).toBeNull();
    expect(await syncSeqOf(user._id)).toBeUndefined();
  });

  it("saves text of exactly the largest size, new and edited", async () => {
    const { push } = await account();
    const promptId = await insertPrompt("What did you keep?");
    const ciphertext = ofBytes(MAX_CIPHERTEXT_BYTES);
    const entry = newEntry({
      ciphertext,
      prompt: { id: promptId, text: "" },
    });

    await push(create(entry));
    await push(change(entry, { contentId: "second", iv: ivOf(2) }));

    const saved = await find(entry.id);
    expect(saved.contentId).toBe("second");
    expect(saved.ciphertext!.length()).toBe(MAX_CIPHERTEXT_BYTES);
  });

  it("gives a trashed entry without trashedAt its updatedAt", async () => {
    const { push } = await account();
    const entry = newEntry({ status: "TRASHED" });

    await push(create(entry));

    expect((await find(entry.id)).trashedAt).toEqual(
      new Date(entry.updatedAt),
    );
  });

  // What pull sends for an entry of a user without a salt.
  it("refuses an entry with an empty salt as STALE_KEY", async () => {
    const { push } = await account();

    await expect(push(create(newEntry({ salt: "" })))).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });
  });

  it("limits a future updatedAt to the server's time", async () => {
    const { push } = await account();
    const future = "2100-01-01T00:00:00.000Z";
    const entry = newEntry({ createdAt: future, updatedAt: future });
    const trashed = newEntry({
      status: "TRASHED",
      trashedAt: future,
      updatedAt: future,
    });
    const before = Date.now();

    await push(create(entry), create(trashed));

    const saved = await find(entry.id);
    for (const date of [
      saved.createdAt,
      saved.updatedAt,
      (await find(trashed.id)).trashedAt!,
    ]) {
      expect(date.getTime()).toBeGreaterThanOrEqual(before);
      expect(date.getTime()).toBeLessThanOrEqual(Date.now());
    }
  });

  it.each([
    ["an id that isn't one", { id: "1" }],
    ["a date that isn't ISO", { updatedAt: "yesterday" }],
    ["text that isn't base64", { ciphertext: "not base64!" }],
    ["empty ciphertext", { ciphertext: "" }],
    ["an entry without ciphertext", { ciphertext: null }],
    ["an entry without an IV", { iv: null }],
    ["a deleted entry with text", { status: "DELETED" as const }],
    [
      "a deleted entry with an IV",
      { status: "DELETED" as const, ciphertext: null },
    ],
  ])("refuses %s", async (_, fields) => {
    const { push } = await account();

    await expect(push(create(newEntry(fields)))).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("refuses the same entry twice in one batch", async () => {
    const { push } = await account();
    const entry = newEntry();

    await expect(
      push(
        create(entry),
        create({ ...entry, id: entry.id.toUpperCase(), contentId: "second" }),
      ),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await find(entry.id)).toBeNull();
  });

  it("refuses more than 20 rows", async () => {
    const { push } = await account();

    await expect(
      push(...Array.from({ length: 21 }, () => create(newEntry()))),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
