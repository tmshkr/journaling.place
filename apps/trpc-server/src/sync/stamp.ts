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
      const entries = await journals
        .find(unstamped, { session })
        .sort({ updatedAt: 1 })
        .toArray();

      for (const entry of entries) {
        const newText =
          !entry.contentId || !sameBytes(entry.iv, entry.stampedIv);
        await journals.updateOne(
          { _id: entry._id },
          {
            $set: stamped(
              {
                syncSeq: nextSeq(),
                contentId: newText ? randomUUID() : entry.contentId,
              },
              entry,
            ),
            ...(!entry.iv && { $unset: { stampedIv: "" } }),
            $inc: { version: 1 },
          },
          { session },
        );
      }
    },
  );
}

function sameBytes(a?: Binary | null, b?: Binary | null) {
  if (!a || !b) return !a && !b;
  return Buffer.from(a.buffer).equals(b.buffer);
}
