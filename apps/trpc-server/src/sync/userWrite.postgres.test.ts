import { ORPCError } from "@orpc/server";
import { createId } from "common/ids.ts";
import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createPostgresTest } from "../postgresTest.ts";
import {
  ENTRIES_CHANGED,
  userWrite,
  type UserTransaction,
} from "./userWrite.ts";

const { prisma, url, createUser } = createPostgresTest();

const saltBytes = new Uint8Array([1, 2, 3]);
const salt = Buffer.from(saltBytes).toString("base64");
const createSaltedUser = () => createUser({ salt: saltBytes });

/** Writes with the user's current key. */
const writeAs = <T>(
  userId: string,
  write: (transaction: UserTransaction) => Promise<T>,
) => userWrite({ prisma, userId, salt, write });

async function insertOne({ tx, user, nextSeq }: UserTransaction) {
  await tx.journal.create({
    data: {
      id: createId(),
      authorId: user.id,
      contentId: "content",
      syncSeq: nextSeq(),
    },
  });
}

async function numbers(authorId: string) {
  const entries = await prisma.journal.findMany({
    where: { authorId },
    orderBy: { syncSeq: "asc" },
  });
  return entries.map(({ syncSeq }) => syncSeq);
}

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

const syncSeqOf = async (id: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id } })).syncSeq;

/** A promise, and the function that resolves it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

describe("userWrite", () => {
  it("numbers 20 simultaneous writes without gaps or repeats", async () => {
    const user = await createSaltedUser();

    await Promise.all(upTo(20).map(() => writeAs(user.id, insertOne)));

    expect(await numbers(user.id)).toEqual(upTo(20));
    expect(await syncSeqOf(user.id)).toBe(20);
  });

  it("never shows a number before every lower one", async () => {
    const user = await createSaltedUser();
    let writing = true;
    const writes = Promise.all(
      upTo(20).map(() => writeAs(user.id, insertOne)),
    ).finally(() => (writing = false));

    const reads: number[][] = [];
    while (writing) reads.push(await numbers(user.id));
    await writes;

    expect(reads.length).toBeGreaterThan(1);
    for (const read of reads) expect(read).toEqual(upTo(read.length));
  });

  it("saves the last of the numbers one write takes", async () => {
    const user = await createSaltedUser();

    await writeAs(user.id, async (tx) => {
      await insertOne(tx);
      await insertOne(tx);
    });
    await writeAs(user.id, async () => {});

    expect(await numbers(user.id)).toEqual([1, 2]);
    expect(await syncSeqOf(user.id)).toBe(2);
  });

  it("returns what the callback returns", async () => {
    const user = await createSaltedUser();
    await expect(writeAs(user.id, async () => "done")).resolves.toBe("done");
  });

  it.each([
    ["isn't the user's current one", new Uint8Array([9])],
    ["was never set", null],
  ])("refuses a salt that %s", async (_, current) => {
    const user = await createUser({ salt: current });
    const write = vi.fn(insertOne);

    const result = writeAs(user.id, write);

    await expect(result).rejects.toBeInstanceOf(ORPCError);
    await expect(result).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "STALE_KEY" },
    });
    expect(write).not.toHaveBeenCalled();
    expect(await syncSeqOf(user.id)).toBe(0);
  });

  it("writes nothing when the callback throws", async () => {
    const user = await createSaltedUser();

    await expect(
      writeAs(user.id, async (tx) => {
        await insertOne(tx);
        throw new Error("no");
      }),
    ).rejects.toThrow("no");

    expect(await numbers(user.id)).toEqual([]);
    expect(await syncSeqOf(user.id)).toBe(0);
  });

  it("makes a second writer wait, and then sees what the first one wrote", async () => {
    const user = await createSaltedUser();
    const [locked, finish] = [gate(), gate()];
    const order: string[] = [];
    const first = writeAs(user.id, async (transaction) => {
      await insertOne(transaction);
      locked.open();
      await finish.opened;
      order.push("first");
    });
    await locked.opened;

    const second = writeAs(user.id, async ({ tx, user }) => {
      order.push("second");
      const seen = await tx.journal.count({ where: { authorId: user.id } });
      return { seen, syncSeq: user.syncSeq };
    });
    // Long enough for the second to get in, if nothing kept it out.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(order).toEqual([]);
    finish.open();

    await first;
    await expect(second).resolves.toEqual({ seen: 1, syncSeq: 1 });
    expect(order).toEqual(["first", "second"]);
  });

  it("lets two users write at the same time", async () => {
    const [slow, quick] = [await createSaltedUser(), await createSaltedUser()];
    const [locked, finish] = [gate(), gate()];
    const waiting = writeAs(slow.id, async () => {
      locked.open();
      await finish.opened;
    });
    await locked.opened;

    await writeAs(quick.id, insertOne);

    expect(await numbers(quick.id)).toEqual([1]);
    finish.open();
    await waiting;
  });

  it("goes on for longer than Prisma's 5 seconds", async () => {
    const user = await createSaltedUser();
    await writeAs(user.id, async (transaction) => {
      await new Promise((resolve) => setTimeout(resolve, 5500));
      await insertOne(transaction);
    });
    expect(await numbers(user.id)).toEqual([1]);
  }, 15_000);

  it("sends no signal for a write that is rolled back", async () => {
    const [failing, saving] = [
      await createSaltedUser(),
      await createSaltedUser(),
    ];
    const client = new Client({ connectionString: url });
    await client.connect();
    const signals: (string | undefined)[] = [];
    client.on("notification", ({ payload }) => signals.push(payload));
    await client.query(`LISTEN ${ENTRIES_CHANGED}`);

    await expect(
      writeAs(failing.id, async (transaction) => {
        await insertOne(transaction);
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    await writeAs(saving.id, insertOne);

    // They arrive in order, so the first one's would be here by now.
    await vi.waitFor(() => expect(signals).toEqual([saving.id]));
    await client.end();
  });
});
