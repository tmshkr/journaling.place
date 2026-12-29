import type { SyncEntry } from "common/sync/schemas.ts";
import { Binary, ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMongoTest } from "../mongoTest.ts";

const { users, journals, createUser, insertJournal, createClient } =
  createMongoTest();

const salt = Buffer.alloc(16, 1).toString("base64");
const newSalt = Buffer.alloc(16, 2).toString("base64");
const binary = (base64: string) => new Binary(Buffer.from(base64, "base64"));

const base64 = (text: string) => Buffer.from(text).toString("base64");
const ivOf = (fill: number) => Buffer.alloc(12, fill).toString("base64");

/** A check made with a new key. */
const checkOf = (fill: number) => ({
  ciphertext: Buffer.alloc(32, fill).toString("base64"),
  iv: ivOf(fill),
});
const keyCheck = checkOf(2);

/** As the device re-encrypts an entry. */
const reencrypted = (id: string | ObjectId) => ({
  id: id.toString(),
  ciphertext: base64("new key"),
  iv: ivOf(2),
});

/** A new entry, encrypted with the old key, as a device pushes it. */
function newRow() {
  const entry: SyncEntry = {
    id: new ObjectId().toHexString(),
    contentId: "pushed",
    status: "ACTIVE",
    ciphertext: base64("old key"),
    iv: ivOf(1),
    salt,
    prompt: null,
    version: 0,
    trashedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  return { entry, base: null };
}

/**
 * A user with an entry of each status, the deleted one already empty, and a
 * device that has pulled them.
 */
async function account() {
  const user = await createUser({
    salt: binary(salt),
    keyCheck: {
      salt: binary(salt),
      ciphertext: new Binary(Buffer.alloc(32, 1)),
      iv: binary(ivOf(1)),
    },
  });
  const updatedAt = new Date("2026-01-01T00:00:00.000Z");
  const active = await insertJournal(user._id, { updatedAt });
  const trashed = await insertJournal(user._id, {
    status: "TRASHED",
    updatedAt,
  });
  const deleted = await insertJournal(user._id, {
    status: "DELETED",
    ciphertext: null,
    iv: null,
  });

  const client = createClient(user);
  const pull = () => client.sync.pull({ after: 0, limit: 100 });
  const { checkpoint } = await pull();
  const change = (
    ids: (string | ObjectId)[] = [active._id, trashed._id],
    at = checkpoint,
  ) =>
    client.sync.changePassword({
      salt,
      newSalt,
      keyCheck,
      checkpoint: at,
      entries: ids.map(reencrypted),
    });

  return { user, client, pull, change, checkpoint, active, trashed, deleted };
}

/** Everything that a password change writes to. */
const stored = async (authorId: ObjectId) => ({
  user: await users.findOne({ _id: authorId }),
  entries: await journals.find({ authorId }).sort({ _id: 1 }).toArray(),
});

const outOfDate = { code: "CONFLICT", data: { reason: "OUT_OF_DATE" } };

describe("sync.changePassword", () => {
  it("replaces every entry's ciphertext, keeps its contentId and updatedAt, and numbers it again", async () => {
    const { user, pull, change, checkpoint, deleted } = await account();
    const before = await pull();
    const storedDeleted = await journals.findOne({ _id: deleted._id });
    const started = Date.now();

    const result = await change();

    const after = await pull();
    expect(result).toEqual({ checkpoint: checkpoint + 2 });
    expect(after).toMatchObject({
      checkpoint: result.checkpoint,
      salt: newSalt,
    });
    const changed = after.entries.filter(({ status }) => status !== "DELETED");
    expect(changed).toEqual(
      before.entries
        .filter(({ status }) => status !== "DELETED")
        .map((entry) => ({
          ...entry,
          ciphertext: base64("new key"),
          iv: ivOf(2),
          salt: newSalt,
          version: entry.version + 1,
        })),
    );
    const { entries } = await stored(user._id);
    for (const entry of entries.filter(({ status }) => status !== "DELETED")) {
      expect(entry.stampedIv).toEqual(binary(ivOf(2)));
      expect(entry.syncSeq).toBeGreaterThan(checkpoint);
      // So that old tabs get the new text.
      expect(entry.writtenAt!.getTime()).toBeGreaterThanOrEqual(started);
    }
    expect(await journals.findOne({ _id: deleted._id })).toEqual(storedDeleted);
  });

  it("replaces the check together with the salt", async () => {
    const { user, client, change } = await account();
    await change();
    await expect(client.sync.getKeyCheck()).resolves.toEqual({
      salt: newSalt,
      keyCheck,
    });
    expect((await stored(user._id)).user!.keyCheck).toEqual({
      salt: binary(newSalt),
      ciphertext: binary(keyCheck.ciphertext),
      iv: binary(keyCheck.iv),
    });
  });

  // As a second device, which has to learn that it needs the new password.
  it("lets a client that connected before the change sync, on the same connection", async () => {
    const { user, change, active } = await account();
    const other = createClient(user);
    await change();

    await expect(
      other.sync.push({ salt, rows: [newRow()] }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });
    const page = await other.sync.pull({ after: 0, limit: 100 });
    expect(page.salt).toBe(newSalt);
    expect(
      page.entries.find(({ id }) => id === active._id.toString()),
    ).toMatchObject({
      ciphertext: base64("new key"),
      iv: ivOf(2),
      salt: newSalt,
    });
    await expect(
      other.journal.createJournal({
        ciphertext: Buffer.from("old key").toJSON(),
        iv: Buffer.alloc(12, 1).toJSON(),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("refuses with CONFLICT OUT_OF_DATE if anything was written after the checkpoint", async () => {
    const { user, client, change } = await account();
    await client.sync.push({ salt, rows: [newRow()] });
    const before = await stored(user._id);

    await expect(change()).rejects.toMatchObject(outOfDate);

    expect(await stored(user._id)).toEqual(before);
  });

  // As after the database is restored from a backup.
  it("refuses with CONFLICT OUT_OF_DATE a checkpoint that the user hasn't reached", async () => {
    const { user, change, checkpoint } = await account();
    const before = await stored(user._id);

    await expect(change(undefined, checkpoint + 1)).rejects.toMatchObject(
      outOfDate,
    );

    expect(await stored(user._id)).toEqual(before);
  });

  it.each([
    ["as the old salt", salt],
    // The bits that the padding leaves over don't change the bytes.
    ["as other base64 of the same bytes", salt.replace("Q==", "R==")],
  ])("refuses a new salt that's the old one, written %s", async (_, same) => {
    const { user, client, checkpoint, active, trashed } = await account();
    const before = await stored(user._id);

    await expect(
      client.sync.changePassword({
        salt,
        newSalt: same,
        keyCheck,
        checkpoint,
        entries: [active._id, trashed._id].map(reencrypted),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await stored(user._id)).toEqual(before);
  });

  it("refuses an entry that older code wrote since the last pull, until the device has pulled it", async () => {
    const { user, pull, change, active, trashed } = await account();
    const added = await insertJournal(user._id);
    const ids = [active._id, trashed._id, added._id];
    const before = await stored(user._id);

    await expect(change(ids)).rejects.toMatchObject(outOfDate);
    expect(await stored(user._id)).toEqual(before);

    const { checkpoint } = await pull();
    await expect(change(ids, checkpoint)).resolves.toEqual({
      checkpoint: checkpoint + 3,
    });
  });

  it("refuses if an entry that isn't deleted is missing", async () => {
    const { user, change, active, trashed } = await account();
    const before = await stored(user._id);

    for (const id of [active._id, trashed._id]) {
      await expect(change([id])).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }

    expect(await stored(user._id)).toEqual(before);
  });

  it.each(["unknown", "another user's", "deleted", "repeated"])(
    "refuses an id that's %s",
    async (kind) => {
      const { user, change, active, trashed, deleted } = await account();
      const theirs = await insertJournal((await createUser())._id);
      const id = {
        unknown: new ObjectId(),
        "another user's": theirs._id,
        deleted: deleted._id,
        repeated: active._id,
      }[kind]!;
      const before = await stored(user._id);

      await expect(change([active._id, trashed._id, id])).rejects.toMatchObject(
        { code: "BAD_REQUEST" },
      );

      expect(await stored(user._id)).toEqual(before);
      expect(await journals.findOne({ _id: theirs._id })).toEqual(theirs);
    },
  );

  it("doesn't require an entry that has no text", async () => {
    const { user, pull, change } = await account();
    const empty = await insertJournal(user._id, { ciphertext: null, iv: null });
    const { checkpoint } = await pull();

    await change(undefined, checkpoint);

    expect((await journals.findOne({ _id: empty._id }))!.ciphertext).toBeNull();
  });

  it("changes the salt of a user with no entries", async () => {
    const user = await createUser({ salt: binary(salt) });

    await expect(
      createClient(user).sync.changePassword({
        salt,
        newSalt,
        keyCheck,
        checkpoint: 0,
        entries: [],
      }),
    ).resolves.toEqual({ checkpoint: 0 });

    expect((await users.findOne({ _id: user._id }))!.salt).toEqual(
      binary(newSalt),
    );
  });

  it("refuses a salt that isn't the user's as STALE_KEY", async () => {
    const { user, client, checkpoint, active, trashed } = await account();
    const before = await stored(user._id);

    await expect(
      client.sync.changePassword({
        salt: Buffer.alloc(16, 3).toString("base64"),
        newSalt,
        keyCheck,
        checkpoint,
        entries: [active._id, trashed._id].map(reencrypted),
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });

    expect(await stored(user._id)).toEqual(before);
  });

  it.each([
    ["a new salt that isn't 16 bytes", { newSalt: base64("short") }],
    ["an iv that isn't 12 bytes", { entry: { iv: base64("short") } }],
    ["empty ciphertext", { entry: { ciphertext: "" } }],
    ["no check", { keyCheck: undefined }],
    [
      "a check of another size",
      { keyCheck: { ...keyCheck, iv: ivOf(2) + "AAAA" } },
    ],
  ])("refuses %s", async (_, { entry, ...fields }: any) => {
    const { user, client, checkpoint, active, trashed } = await account();
    const before = await stored(user._id);

    await expect(
      client.sync.changePassword({
        salt,
        newSalt,
        keyCheck,
        checkpoint,
        entries: [
          { ...reencrypted(active._id), ...entry },
          reencrypted(trashed._id),
        ],
        ...fields,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await stored(user._id)).toEqual(before);
  });

  it("a push with the old salt, sent at the same moment, either lands before and fails the change, or is refused", async () => {
    for (let run = 0; run < 20; run++) {
      const { user, client, change } = await account();
      const calls = [
        () => client.sync.push({ salt, rows: [newRow()] }),
        () => change(),
      ];
      // Each call goes first half of the time.
      if (run % 2) calls.reverse();

      const results = await Promise.allSettled(calls.map((call) => call()));
      if (run % 2) results.reverse();
      const [push, changed] = results;

      const { user: saved, entries } = await stored(user._id);
      const texts = entries.flatMap(({ ciphertext }) =>
        ciphertext ? [Buffer.from(ciphertext.buffer).toString()] : [],
      );
      if (changed.status === "fulfilled") {
        expect(push).toMatchObject({
          status: "rejected",
          reason: { code: "CONFLICT", data: { reason: "STALE_KEY" } },
        });
        expect(saved!.salt).toEqual(binary(newSalt));
        expect(texts).toEqual(["new key", "new key"]);
      } else {
        expect(changed.reason).toMatchObject(outOfDate);
        expect(push.status).toBe("fulfilled");
        expect(saved!.salt).toEqual(binary(salt));
        expect(texts).toContain("old key");
        expect(texts).not.toContain("new key");
      }
    }
  });

  it("carries out one of two changes from the same salt, and refuses the other as STALE_KEY", async () => {
    for (let run = 0; run < 20; run++) {
      const { user, client, checkpoint, active, trashed } = await account();
      const salts = [2, 3].map((fill) =>
        Buffer.alloc(16, fill).toString("base64"),
      );
      const change = (newSalt: string) =>
        client.sync.changePassword({
          salt,
          newSalt,
          keyCheck,
          checkpoint,
          entries: [active._id, trashed._id].map(reencrypted),
        });

      const results = await Promise.allSettled(salts.map(change));

      const done = results.findIndex(({ status }) => status === "fulfilled");
      const { user: saved } = await stored(user._id);
      expect(saved!.salt).toEqual(binary(salts[done]));
      const staleKey = {
        code: "CONFLICT",
        data: { reason: "STALE_KEY" },
      };
      expect(results[1 - done]).toMatchObject({
        status: "rejected",
        reason: staleKey,
      });
      // Also when it arrives long after the other one.
      await expect(change(salts[1 - done])).rejects.toMatchObject(staleKey);
    }
  });

  it("refuses as STALE_KEY a push that was authorized before the change was saved", async () => {
    const { user, change } = await account();
    const pusher = createClient(user, () => change());
    const row = newRow();

    await expect(pusher.sync.push({ salt, rows: [row] })).rejects.toMatchObject(
      {
        code: "CONFLICT",
        data: { reason: "STALE_KEY" },
      },
    );

    expect((await stored(user._id)).user!.salt).toEqual(binary(newSalt));
    expect(
      await journals.findOne({ _id: new ObjectId(row.entry.id) }),
    ).toBeNull();
  });

  it("blocks legacy writers afterwards", async () => {
    const { user, change, active } = await account();
    await change();
    const before = await stored(user._id);
    // A tab that connected after the change has the new salt, but may still
    // encrypt with the old key.
    const legacy = createClient({ ...user, salt: binary(newSalt) });
    const bytes = {
      ciphertext: Buffer.from("old key").toJSON(),
      iv: Buffer.alloc(12, 1).toJSON(),
    };

    for (const write of [
      () => legacy.journal.createJournal(bytes),
      () =>
        legacy.journal.updateJournal({ id: active._id.toString(), ...bytes }),
      () =>
        legacy.journal.updateJournalStatus({
          id: active._id.toString(),
          status: "TRASHED",
        }),
      () =>
        legacy.user.updatePassword({
          salt: Buffer.alloc(16, 3).toJSON(),
          journals: [],
        }),
    ]) {
      await expect(write()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }

    expect(await stored(user._id)).toEqual(before);
  });
});
