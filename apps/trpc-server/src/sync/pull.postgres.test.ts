import { createId } from "common/ids.ts";
import { MAX_CIPHERTEXT_BYTES, syncEntrySchema } from "common/sync/schemas.ts";
import type { PrismaClient } from "common/prisma/generated/client.ts";
import { describe, expect, it } from "vitest";
import { createPostgresTest } from "../postgresTest.ts";
import { pushEntry } from "../pushEntry.ts";
import { createTestClient } from "../testClient.ts";

const { prisma, createUser, insertJournal, createClient } =
  createPostgresTest();

const salt = new Uint8Array([1, 2, 3]);
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

async function account() {
  const user = await createUser({ salt });
  const client = createClient(user);
  const pull = (after = 0, limit = 20) => client.sync.pull({ after, limit });
  return { user, client, pull };
}

const syncSeqOf = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id } })).syncSeq;

const ids = (entries: { id: string }[]) => entries.map(({ id }) => id);

/**
 * A client whose pull is interrupted by `write` between its two reads: as soon
 * as it has read the user or the entries, whichever comes first.
 */
function interruptedClient(userId: string, write: () => Promise<unknown>) {
  let written = false;
  const interrupted = prisma.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query, __internalParams }: any) {
          const result = await query(args);
          // Authorizing reads the user too, but not in a transaction.
          if (!written && __internalParams.transaction) {
            written = true;
            await write();
          }
          return result;
        },
      },
    },
  }) as unknown as PrismaClient;
  return createTestClient({ userId, salt }, { prisma: interrupted });
}

describe("sync.pull", () => {
  it("returns 50 entries with equal updatedAt in three pages, each exactly once", async () => {
    const { user, pull } = await account();
    const updatedAt = new Date(2026, 0, 1);
    const entries = Array.from({ length: 50 }, (_, i) => ({
      id: createId(),
      authorId: user.id,
      updatedAt,
      syncSeq: i + 1,
      contentId: "content",
    }));
    await prisma.journal.createMany({ data: entries });
    await prisma.user.update({
      where: { id: user.id },
      data: { syncSeq: 50 },
    });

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
    expect(pages.flat().sort()).toEqual(ids(entries).sort());
    expect((await pull(third.checkpoint)).entries).toEqual([]);
  });

  it("returns an entry written between two pages, and ends with the user's syncSeq as checkpoint", async () => {
    const { user, client, pull } = await account();
    await Promise.all([1, 2, 3].map(() => insertJournal(user.id)));
    const first = await pull(0, 2);

    const written = await pushEntry(client, salt);
    const second = await pull(first.checkpoint);

    expect(first.checkpoint).toBe(2);
    expect(ids(second.entries)).toContain(written);
    expect(second.entries).toHaveLength(2);
    expect(second.checkpoint).toBe(await syncSeqOf(user.id));
  });

  // Otherwise the checkpoint could pass an entry that the page doesn't have.
  it("reads the user and the entries as they were at one moment", async () => {
    const { user, client, pull } = await account();
    const before = await insertJournal(user.id);
    let written = "";
    const interrupted = interruptedClient(user.id, async () => {
      written = await pushEntry(client, salt);
    });

    const page = await interrupted.sync.pull({ after: 0, limit: 20 });

    expect(written).not.toBe("");
    expect(ids(page.entries)).toEqual([before.id]);
    expect(page.checkpoint).toBe(1);
    expect(ids((await pull(page.checkpoint)).entries)).toEqual([written]);
  });

  it("returns an entry as it is sent, with the user's salt and the prompt", async () => {
    const { user, pull } = await account();
    const text = "What happened today?";
    const { id: promptId } = await prisma.prompt.create({
      data: { id: createId(), text },
    });
    const trashedAt = new Date(2026, 0, 2);
    const entry = await insertJournal(user.id, {
      status: "TRASHED",
      promptId,
      trashedAt,
    });

    const page = await pull();

    expect(page).toEqual({
      salt: base64(salt),
      checkpoint: 1,
      isLast: true,
      entries: [
        {
          id: entry.id,
          contentId: expect.any(String),
          status: "TRASHED",
          ciphertext: base64(entry.ciphertext!),
          iv: base64(entry.iv!),
          salt: base64(salt),
          prompt: { id: promptId, text },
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
    await insertJournal(user.id);

    const page = await createClient(user).sync.pull({ after: 0, limit: 20 });

    expect(page.salt).toBeNull();
    expect(syncEntrySchema.parse(page.entries[0]).salt).toBe("");
  });

  it("includes deleted entries, without ciphertext, iv or prompt", async () => {
    const { user, pull } = await account();
    // Older code deletes by nulling the text, and leaves the prompt.
    const { id: promptId } = await prisma.prompt.create({
      data: { id: createId(), text: "What did you dream?" },
    });
    await insertJournal(user.id, {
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
    await insertJournal(user.id, { ciphertext: null, iv: null });

    const { entries } = await pull();

    expect(entries).toMatchObject([
      { status: "ACTIVE", ciphertext: null, iv: null },
    ]);
  });

  // About as much as the largest page that the web app can have sent.
  it("returns a page of entries of the largest size", async () => {
    const { user, pull } = await account();
    const ciphertext = new Uint8Array(MAX_CIPHERTEXT_BYTES).fill(7);
    for (let i = 0; i < 4; i++) await insertJournal(user.id, { ciphertext });

    const { entries } = await pull();

    expect(entries).toHaveLength(4);
    const sent = base64(ciphertext);
    // Not toEqual, which would print all of it on failure.
    expect(entries.every((entry) => entry.ciphertext === sent)).toBe(true);
  }, 60_000);

  it("starts over for a checkpoint from before the database was restored", async () => {
    const { user, pull } = await account();
    const entries = await Promise.all(
      [1, 2, 3].map(() => insertJournal(user.id)),
    );
    const { checkpoint } = await pull();

    const page = await pull(checkpoint + 1, 2);
    expect(page.entries).toHaveLength(2);
    expect(page.checkpoint).toBe(2);
    expect(page.isLast).toBe(false);
    const rest = await pull(page.checkpoint, 2);
    expect(ids([...page.entries, ...rest.entries]).sort()).toEqual(
      ids(entries).sort(),
    );
    // One that is up to date still gets nothing.
    expect((await pull(checkpoint)).entries).toEqual([]);
  });

  it("never returns another user's entries", async () => {
    const { user, pull } = await account();
    const other = await createUser();
    const mine = await insertJournal(user.id);
    await insertJournal(other.id);

    expect(ids((await pull()).entries)).toEqual([mine.id]);
  });

  // Each can have 22 MiB of base64, and Node can't make a longer string than
  // 512 MiB of the reply.
  it("returns at most 20 entries at a time", async () => {
    const { pull } = await account();

    await expect(pull(0, 21)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
