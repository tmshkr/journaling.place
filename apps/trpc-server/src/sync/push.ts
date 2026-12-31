import { ORPCError } from "@orpc/server";
import type { Journal } from "common/prisma/generated/client.ts";
import {
  base64Schema,
  MAX_CIPHERTEXT_BYTES,
  pushRowSchema,
  type PushRow,
} from "common/sync/schemas.ts";
import { z } from "zod";
import { fromBase64 } from "../bytes.ts";
import { sessionProcedure } from "../index.ts";
import { decidePush } from "./decidePush.ts";
import { toSyncEntries } from "./toSyncEntries.ts";
import { userWrite, type UserTransaction } from "./userWrite.ts";

/**
 * Saves the entries that a device changed, in one transaction. A row that
 * conflicts with the server's version isn't saved, and that version is
 * returned.
 */
export const push = sessionProcedure
  .input(
    z.object({
      salt: base64Schema,
      rows: z
        .array(pushRowSchema)
        .max(20)
        .refine(
          (rows) =>
            new Set(rows.map(({ entry }) => entry.id)).size === rows.length,
          "The same entry twice",
        ),
    }),
  )
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { salt, rows } = input;
    // A row encrypted with another key would be saved as if it were this one.
    const key = Buffer.from(salt, "base64");
    if (
      rows.some(({ entry }) => !key.equals(Buffer.from(entry.salt, "base64")))
    ) {
      throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
    }
    // The devices have the same limit, and would refuse such an entry.
    const tooLarge = rows.find(
      ({ entry }) =>
        Buffer.byteLength(entry.ciphertext ?? "", "base64") >
        MAX_CIPHERTEXT_BYTES,
    );
    if (tooLarge) {
      throw new ORPCError("PAYLOAD_TOO_LARGE", {
        data: { reason: "TOO_LARGE", id: tooLarge.entry.id },
      });
    }

    const conflicts = await userWrite({
      prisma,
      userId: user.id,
      salt,
      write: async (transaction) => {
        const conflicting: Journal[] = [];
        for (const row of rows) {
          const current = await applyRow(transaction, row);
          if (current) conflicting.push(current);
        }
        // `salt` is the user's current one, or userWrite would have refused.
        return toSyncEntries(transaction.tx, conflicting, salt);
      },
    });
    return { conflicts };
  });

/** Returns the server's version of the entry if the row conflicts with it. */
async function applyRow(transaction: UserTransaction, row: PushRow) {
  const { tx, user, nextSeq } = transaction;
  const { id } = row.entry;

  const current = await tx.journal.findUnique({ where: { id } });
  if (current && current.authorId !== user.id) {
    throw new ORPCError("NOT_FOUND", { data: { id } });
  }

  const decision = decidePush(current, row);
  switch (decision) {
    case "conflict":
      return current;
    case "acknowledge":
      // A new number, so that the device pulls it and sees that it's saved.
      await tx.journal.update({
        where: { id },
        data: { syncSeq: nextSeq() },
        select: { id: true },
      });
      return;
    case "insert":
      return insertEntry(transaction, row.entry);
    case "update":
      return updateEntry(transaction, row.entry, current!, 1);
    case "trashThenDelete":
      // Trashing and deleting are two writes.
      return updateEntry(transaction, row.entry, current!, 2);
  }
}

async function insertEntry(
  { tx, user, nextSeq }: UserTransaction,
  entry: PushRow["entry"],
) {
  const now = new Date();
  const isDeleted = entry.status === "DELETED";
  const updatedAt = notAfter(entry.updatedAt, now);
  // The prompt may be gone, which mustn't keep the entry from being saved.
  const prompt =
    !isDeleted && entry.prompt
      ? await tx.prompt.findUnique({
          where: { id: entry.prompt.id },
          select: { id: true },
        })
      : null;

  await tx.journal.create({
    data: {
      id: entry.id,
      authorId: user.id,
      promptId: prompt?.id,
      ...(!isDeleted && newText(entry)),
      status: entry.status,
      trashedAt:
        trashedAtOf(entry, now) ??
        (entry.status === "TRASHED" ? updatedAt : null),
      createdAt: notAfter(entry.createdAt, now),
      updatedAt,
      version: 1,
      syncSeq: nextSeq(),
      contentId: entry.contentId,
    },
    select: { id: true },
  });
}

/**
 * Leaves the creation date, the text if the entry's version of it is the one
 * the server has, and, unless the entry is deleted, the prompt.
 */
async function updateEntry(
  { tx, nextSeq }: UserTransaction,
  entry: PushRow["entry"],
  current: Journal,
  writes: number,
) {
  const now = new Date();
  const updatedAt = notAfter(entry.updatedAt, now);
  const trashedAt = trashedAtOf(entry, now) ?? current.trashedAt;
  const changes = {
    ACTIVE: () => ({ ...textOf(entry, current), trashedAt: null }),
    TRASHED: () => ({
      ...textOf(entry, current),
      trashedAt: trashedAt ?? updatedAt,
    }),
    DELETED: () => ({ ciphertext: null, iv: null, promptId: null, trashedAt }),
  };

  await tx.journal.update({
    where: { id: current.id },
    data: {
      ...changes[entry.status](),
      status: entry.status,
      contentId: entry.contentId,
      updatedAt,
      syncSeq: nextSeq(),
      version: { increment: writes },
    },
    select: { id: true },
  });
}

/**
 * What to write of the entry's text: nothing for the same contentId, which means
 * the same text, so that a change of status can't erase or replace it.
 */
const textOf = (entry: PushRow["entry"], current: Journal) =>
  entry.contentId === current.contentId ? {} : newText(entry);

/** The pushed text, for a version of it that the server doesn't have yet. */
function newText({ id, ciphertext, iv }: PushRow["entry"]) {
  const ivBytes = iv && fromBase64(iv);
  if (!ciphertext || !ivBytes || ivBytes.length !== 12) {
    throw new ORPCError("BAD_REQUEST", {
      message: "New text needs a ciphertext and a 12-byte iv",
      data: { id },
    });
  }
  return { ciphertext: fromBase64(ciphertext), iv: ivBytes };
}

const trashedAtOf = ({ status, trashedAt }: PushRow["entry"], now: Date) =>
  status !== "ACTIVE" && trashedAt ? notAfter(trashedAt, now) : undefined;

// A device's clock can be wrong, and an entry from the future would stay at
// the top of the list.
const notAfter = (date: string, now: Date) =>
  new Date(Math.min(Date.parse(date), now.getTime()));
