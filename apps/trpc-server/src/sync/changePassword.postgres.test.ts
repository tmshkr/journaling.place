import { createId } from "common/ids.ts";
import type { SyncEntry } from "common/sync/schemas.ts";
import { describe, expect, it } from "vitest";
import { createPostgresTest } from "../postgresTest.ts";
import { CHANGE_TIMEOUT_MS } from "./changePassword.ts";

const { prisma, createUser, insertJournal, createClient } =
  createPostgresTest();

const salt = Buffer.alloc(16, 1).toString("base64");
const newSalt = Buffer.alloc(16, 2).toString("base64");
const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, "base64"));

const base64 = (text: string) => Buffer.from(text).toString("base64");
const ivOf = (fill: number) => Buffer.alloc(12, fill).toString("base64");

/** A check made with a new key. */
const checkOf = (fill: number) => ({
  ciphertext: Buffer.alloc(32, fill).toString("base64"),
  iv: ivOf(fill),
});
const keyCheck = checkOf(2);

/** As the device re-encrypts an entry. */
const reencrypted = (id: string) => ({
  id,
  ciphertext: base64("new key"),
  iv: ivOf(2),
});

/** A new entry, encrypted with the old key, as a device pushes it. */
function newRow() {
  const entry: SyncEntry = {
    id: createId(),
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
    salt: bytes(salt),
    keyCheckCiphertext: new Uint8Array(32).fill(1),
    keyCheckIv: bytes(ivOf(1)),
  });
  const updatedAt = new Date("2026-01-01T00:00:00.000Z");
  const active = await insertJournal(user.id, { updatedAt });
  const trashed = await insertJournal(user.id, {
    status: "TRASHED",
    updatedAt,
  });
  const deleted = await insertJournal(user.id, {
    status: "DELETED",
    ciphertext: null,
    iv: null,
  });

  const client = createClient(user);
  const pull = () => client.sync.pull({ after: 0, limit: 20 });
  const { checkpoint } = await pull();
  const change = (ids: string[] = [active.id, trashed.id], at = checkpoint) =>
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
const stored = async (authorId: string) => ({
  user: await prisma.user.findUniqueOrThrow({ where: { id: authorId } }),
  entries: await prisma.journal.findMany({
    where: { authorId },
    orderBy: { id: "asc" },
  }),
});
const find = (id: string) =>
  prisma.journal.findUniqueOrThrow({ where: { id } });

const outOfDate = { code: "CONFLICT", data: { reason: "OUT_OF_DATE" } };

describe("sync.changePassword", () => {
  it("replaces every entry's ciphertext, keeps its contentId and updatedAt, and numbers it again", async () => {
    const { user, pull, change, checkpoint, deleted } = await account();
    const before = await pull();
    const storedDeleted = await find(deleted.id);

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
    const { entries } = await stored(user.id);
    for (const entry of entries.filter(({ status }) => status !== "DELETED")) {
      expect(entry.syncSeq).toBeGreaterThan(checkpoint);
    }
    expect(await find(deleted.id)).toEqual(storedDeleted);
  });

  it("replaces the check together with the salt", async () => {
    const { user, client, change } = await account();
    await change();
    await expect(client.sync.getKeyCheck()).resolves.toEqual({
      salt: newSalt,
      keyCheck,
    });
    expect((await stored(user.id)).user).toMatchObject({
      keyCheckCiphertext: bytes(keyCheck.ciphertext),
      keyCheckIv: bytes(keyCheck.iv),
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
    const page = await other.sync.pull({ after: 0, limit: 20 });
    expect(page.salt).toBe(newSalt);
    expect(page.entries.find(({ id }) => id === active.id)).toMatchObject({
      ciphertext: base64("new key"),
      iv: ivOf(2),
      salt: newSalt,
    });
  });

  it("refuses with CONFLICT OUT_OF_DATE if anything was written after the checkpoint", async () => {
    const { user, client, change } = await account();
    await client.sync.push({ salt, rows: [newRow()] });
    const before = await stored(user.id);

    await expect(change()).rejects.toMatchObject(outOfDate);

    expect(await stored(user.id)).toEqual(before);
  });

  // As after the database is restored from a backup.
  it("refuses with CONFLICT OUT_OF_DATE a checkpoint that the user hasn't reached", async () => {
    const { user, change, checkpoint } = await account();
    const before = await stored(user.id);

    await expect(change(undefined, checkpoint + 1)).rejects.toMatchObject(
      outOfDate,
    );

    expect(await stored(user.id)).toEqual(before);
  });

  it.each([
    ["as the old salt", salt],
    // The bits that the padding leaves over don't change the bytes.
    ["as other base64 of the same bytes", salt.replace("Q==", "R==")],
  ])("refuses a new salt that's the old one, written %s", async (_, same) => {
    const { user, client, checkpoint, active, trashed } = await account();
    const before = await stored(user.id);

    await expect(
      client.sync.changePassword({
        salt,
        newSalt: same,
        keyCheck,
        checkpoint,
        entries: [active.id, trashed.id].map(reencrypted),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await stored(user.id)).toEqual(before);
  });

  it("refuses if an entry that isn't deleted is missing", async () => {
    const { user, change, active, trashed } = await account();
    const before = await stored(user.id);

    for (const id of [active.id, trashed.id]) {
      await expect(change([id])).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }

    expect(await stored(user.id)).toEqual(before);
  });

  it.each(["unknown", "another user's", "deleted", "repeated"])(
    "refuses an id that's %s",
    async (kind) => {
      const { user, change, active, trashed, deleted } = await account();
      const theirs = await insertJournal((await createUser()).id);
      const id = {
        unknown: createId(),
        "another user's": theirs.id,
        deleted: deleted.id,
        repeated: active.id,
      }[kind]!;
      const before = await stored(user.id);

      await expect(change([active.id, trashed.id, id])).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });

      expect(await stored(user.id)).toEqual(before);
      expect(await find(theirs.id)).toEqual(theirs);
    },
  );

  it("doesn't require an entry that has no text", async () => {
    const { user, pull, change } = await account();
    const empty = await insertJournal(user.id, { ciphertext: null, iv: null });
    const { checkpoint } = await pull();

    await change(undefined, checkpoint);

    expect((await find(empty.id)).ciphertext).toBeNull();
  });

  it("changes the salt of a user with no entries", async () => {
    const user = await createUser({ salt: bytes(salt) });

    await expect(
      createClient(user).sync.changePassword({
        salt,
        newSalt,
        keyCheck,
        checkpoint: 0,
        entries: [],
      }),
    ).resolves.toEqual({ checkpoint: 0 });

    expect((await stored(user.id)).user.salt).toEqual(bytes(newSalt));
  });

  it("refuses a salt that isn't the user's as STALE_KEY", async () => {
    const { user, client, checkpoint, active, trashed } = await account();
    const before = await stored(user.id);

    await expect(
      client.sync.changePassword({
        salt: Buffer.alloc(16, 3).toString("base64"),
        newSalt,
        keyCheck,
        checkpoint,
        entries: [active.id, trashed.id].map(reencrypted),
      }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });

    expect(await stored(user.id)).toEqual(before);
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
    const before = await stored(user.id);

    await expect(
      client.sync.changePassword({
        salt,
        newSalt,
        keyCheck,
        checkpoint,
        entries: [
          { ...reencrypted(active.id), ...entry },
          reencrypted(trashed.id),
        ],
        ...fields,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    expect(await stored(user.id)).toEqual(before);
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

      const { user: saved, entries } = await stored(user.id);
      const texts = entries.flatMap(({ ciphertext }) =>
        ciphertext ? [Buffer.from(ciphertext).toString()] : [],
      );
      if (changed.status === "fulfilled") {
        expect(push).toMatchObject({
          status: "rejected",
          reason: { code: "CONFLICT", data: { reason: "STALE_KEY" } },
        });
        expect(saved.salt).toEqual(bytes(newSalt));
        expect(texts).toEqual(["new key", "new key"]);
      } else {
        expect(changed.reason).toMatchObject(outOfDate);
        expect(push.status).toBe("fulfilled");
        expect(saved.salt).toEqual(bytes(salt));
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
          entries: [active.id, trashed.id].map(reencrypted),
        });

      const results = await Promise.allSettled(salts.map(change));

      const done = results.findIndex(({ status }) => status === "fulfilled");
      const { user: saved } = await stored(user.id);
      expect(saved.salt).toEqual(bytes(salts[done]));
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

    expect((await stored(user.id)).user.salt).toEqual(bytes(newSalt));
    expect(
      await prisma.journal.findUnique({ where: { id: row.entry.id } }),
    ).toBeNull();
  });

  // About the largest journal that the web app can send: 75 MiB, which is 100 MiB
  // of base64 in one message. Prisma alone would give up after 5 seconds.
  it("changes a journal of 75 MiB within its limit", async () => {
    const user = await createUser({ salt: bytes(salt) });
    const large = new Uint8Array(15 * 1024 * 1024).fill(1);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push((await insertJournal(user.id, { ciphertext: large })).id);
    }
    const ciphertext = Buffer.alloc(large.length, 2).toString("base64");
    const started = performance.now();

    await createClient(user).sync.changePassword({
      salt,
      newSalt,
      keyCheck,
      checkpoint: 5,
      entries: ids.map((id) => ({ id, ciphertext, iv: ivOf(2) })),
    });

    const took = performance.now() - started;
    console.log(`Changing 75 MiB took ${Math.round(took)} ms`);
    // At most a third, to leave room for a slower server.
    expect(took).toBeLessThan(CHANGE_TIMEOUT_MS / 3);
    for (const id of ids) {
      expect(Buffer.compare((await find(id)).ciphertext!, large)).toBe(1);
    }
  }, 120_000);

  it("changes a journal of many entries", async () => {
    const user = await createUser({ salt: bytes(salt), syncSeq: 3000 });
    const entries = Array.from({ length: 3000 }, (_, i) => ({
      id: createId(),
      authorId: user.id,
      ciphertext: bytes(base64("old key")),
      iv: bytes(ivOf(1)),
      syncSeq: i + 1,
      contentId: `content ${i}`,
    }));
    await prisma.journal.createMany({ data: entries });

    await expect(
      createClient(user).sync.changePassword({
        salt,
        newSalt,
        keyCheck,
        checkpoint: 3000,
        entries: entries.map(({ id }) => reencrypted(id)),
      }),
    ).resolves.toEqual({ checkpoint: 6000 });

    const changed = await prisma.journal.findMany({
      where: { authorId: user.id },
      orderBy: { syncSeq: "asc" },
    });
    expect(
      changed.map(({ id, contentId, syncSeq }) => [id, contentId, syncSeq]),
    ).toEqual(
      entries.map(({ id, contentId, syncSeq }) => [
        id,
        contentId,
        syncSeq + 3000,
      ]),
    );
    expect(
      changed.every(({ ciphertext }) =>
        Buffer.from(ciphertext!).equals(Buffer.from("new key")),
      ),
    ).toBe(true);
  }, 60_000);
});
