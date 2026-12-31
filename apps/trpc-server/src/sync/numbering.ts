import { randomUUID } from "node:crypto";
import type { JournalStatus } from "@prisma/client";
import type { Binary, ObjectId } from "mongodb";
import type { JournalDocument } from "./documents.ts";
import type { UserTransaction } from "./userWrite.ts";

/**
 * Adds to a write the time, and what the entry looks like when it's numbered,
 * so that a later write by code that doesn't number entries can be told apart.
 * Every write that numbers an entry goes through this.
 *
 * `entry` is the entry as it was, for the values the write leaves alone.
 */
export function stamped<Fields extends Partial<JournalDocument>>(
  fields: Fields,
  entry?: JournalDocument,
) {
  const { iv, status } = { ...entry, ...fields } as {
    iv?: Binary | null;
    status: JournalStatus;
  };
  // Without an IV there's no stampedIv, rather than a null one.
  return {
    ...fields,
    ...(iv && { stampedIv: iv }),
    stampedStatus: status,
    writtenAt: new Date(),
  };
}

/**
 * Matches the user's entries that have no number, or that code which doesn't
 * number them has written since they got one.
 */
export function unnumbered(authorId: ObjectId) {
  return {
    authorId,
    $or: [
      { syncSeq: { $exists: false } },
      // A missing IV and a null one are the same.
      {
        $expr: {
          $ne: [{ $ifNull: ["$iv", null] }, { $ifNull: ["$stampedIv", null] }],
        },
      },
      { $expr: { $ne: ["$status", "$stampedStatus"] } },
    ],
  };
}

/** Numbers the entries that `unnumbered` matches. */
export async function numberEntries({
  session,
  journals,
  user,
  nextSeq,
}: UserTransaction) {
  // Without the ciphertext, which numbering doesn't need.
  const entries = await journals
    .find(unnumbered(user._id), {
      session,
      projection: {
        syncSeq: 1,
        status: 1,
        iv: 1,
        stampedIv: 1,
        contentId: 1,
        trashedAt: 1,
        updatedAt: 1,
      },
    })
    .sort({ updatedAt: 1 })
    .toArray();
  // bulkWrite refuses an empty list.
  if (!entries.length) return;

  await journals.bulkWrite(
    entries.map((entry) => ({
      updateOne: {
        filter: { _id: entry._id },
        update: numbering(entry, nextSeq()),
      },
    })),
    { session },
  );
}

function numbering(entry: JournalDocument, syncSeq: number) {
  const newText = !entry.contentId || !sameBytes(entry.iv, entry.stampedIv);
  const fields = {
    syncSeq,
    contentId: newText ? randomUUID() : entry.contentId,
    // Older code trashes and restores without keeping trashedAt.
    ...(entry.status === "TRASHED" &&
      !entry.trashedAt && { trashedAt: entry.updatedAt }),
  };
  const unset = {
    ...(!entry.iv && { stampedIv: "" as const }),
    ...(entry.status === "ACTIVE" && { trashedAt: "" as const }),
  };

  // writtenAt tells tabs from before sync to download an entry again. A first
  // number doesn't need it: they already find the entry by its updatedAt, except
  // after older code's password change, which has never told them.
  const { writtenAt, ...set } = stamped(fields, entry);

  return {
    $set: entry.syncSeq === undefined ? set : { ...set, writtenAt },
    // MongoDB refuses an empty $unset.
    ...(Object.keys(unset).length && { $unset: unset }),
    $inc: { version: 1 },
  };
}

function sameBytes(a?: Binary | null, b?: Binary | null) {
  if (!a || !b) return !a && !b;
  return Buffer.from(a.buffer).equals(b.buffer);
}
