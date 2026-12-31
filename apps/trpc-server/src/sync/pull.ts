import { ObjectId } from "mongodb";
import { z } from "zod";
import { sessionProcedure } from "../index.ts";
import type { JournalDocument, UserDocument } from "./documents.ts";
import { stampJournals } from "./stamp.ts";
import { toSyncEntries } from "./toSyncEntries.ts";

/**
 * The most entries in a reply. Each can have 22 MiB of base64, and the reply is
 * one string, which Node can't make longer than 512 MiB.
 */
const MAX_PAGE = 20;

/**
 * The user's entries written after the checkpoint `after`, in the order they
 * were written, and the checkpoint to ask from next. `isLast` says whether there
 * are no more. A client mustn't tell that from how many it got: a page can be
 * smaller than its `limit`.
 */
export const pull = sessionProcedure
  .input(
    z.object({
      after: z.number().int().nonnegative(),
      limit: z.number().int().min(1).max(MAX_PAGE),
    }),
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { after, limit } = input;
    const db = mongoClient.db();
    const _id = new ObjectId(user.id);

    await stampJournals(mongoClient, user.id);

    const session = mongoClient.startSession();
    try {
      // One snapshot, so that the salt, the checkpoint and the entries belong
      // together.
      return await session.withTransaction(
        async () => {
          const current = await db
            .collection<UserDocument>("User")
            .findOne({ _id }, { session });
          if (!current) throw new Error(`No user ${user.id}`);
          const latest = current.syncSeq ?? 0;
          // A checkpoint past the user's last number is from before the database
          // was restored. Entries that the device doesn't have may have got any
          // of the numbers since then, so it gets all of them.
          const from = after > latest ? 0 : after;
          const entries = await db
            .collection<JournalDocument>("Journal")
            .find({ authorId: _id, syncSeq: { $gt: from } }, { session })
            .sort({ syncSeq: 1 })
            .limit(limit)
            .toArray();

          const salt = current.salt
            ? Buffer.from(current.salt.buffer).toString("base64")
            : null;
          // A full page may not be the last one.
          const isLast = entries.length < limit;
          return {
            entries: await toSyncEntries(mongoClient, session, entries, salt),
            checkpoint: isLast ? latest : entries[entries.length - 1].syncSeq!,
            isLast,
            salt,
          };
        },
        { readConcern: { level: "snapshot" } },
      );
    } finally {
      await session.endSession();
    }
  });
