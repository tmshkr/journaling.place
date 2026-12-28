import { randomUUID } from "node:crypto";
import type { JournalStatus } from "@prisma/client";
import { type Binary, type MongoClient, ObjectId } from "mongodb";
import { inUserSequence, type JournalDocument } from "./userWrite.ts";

/**
 * Adds to a write what the entry looks like when it's numbered, so that a later
 * write by code that doesn't number entries can be told apart. Every write that
 * numbers an entry goes through this.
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
  return { ...fields, ...(iv && { stampedIv: iv }), stampedStatus: status };
}

/**
 * Numbers the user's entries that have no number, or that code which doesn't
 * number them has written since they got one.
 */
export async function stampJournals(mongoClient: MongoClient, userId: string) {
  const unstamped = {
    authorId: new ObjectId(userId),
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

  // Usually there is nothing to number, and then the user isn't written to.
  const found = await mongoClient
    .db()
    .collection<JournalDocument>("Journal")
    .findOne(unstamped, { projection: { _id: 1 } });
  if (!found) return;

  await inUserSequence(
    mongoClient,
    userId,
    async ({ session, journals, nextSeq }) => {
      // Without the ciphertext, which numbering doesn't need.
      const entries = await journals
        .find(unstamped, {
          session,
          projection: {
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
      // Another call may have numbered them since the check above.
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
    },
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

  return {
    $set: stamped(fields, entry),
    // MongoDB refuses an empty $unset.
    ...(Object.keys(unset).length && { $unset: unset }),
    $inc: { version: 1 },
  };
}

function sameBytes(a?: Binary | null, b?: Binary | null) {
  if (!a || !b) return !a && !b;
  return Buffer.from(a.buffer).equals(b.buffer);
}
