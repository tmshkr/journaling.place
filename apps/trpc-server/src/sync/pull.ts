import { ObjectId } from "mongodb";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";
import { stampJournals } from "./stamp.ts";
import { toSyncEntries } from "./toSyncEntries.ts";
import type { JournalDocument, UserDocument } from "./userWrite.ts";

/**
 * The user's entries written after the checkpoint `after`, in the order they
 * were written, and the checkpoint to ask from next.
 */
export const pull = authorizedProcedure
  .input(
    z.object({
      after: z.number().int().nonnegative(),
      limit: z.number().int().min(1).max(100),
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
          const entries = await db
            .collection<JournalDocument>("Journal")
            .find({ authorId: _id, syncSeq: { $gt: after } }, { session })
            .sort({ syncSeq: 1 })
            .limit(limit)
            .toArray();

          const salt = current.salt
            ? Buffer.from(current.salt.buffer).toString("base64")
            : null;
          return {
            entries: await toSyncEntries(mongoClient, session, entries, salt),
            // A full page may not be the last one.
            checkpoint:
              entries.length === limit
                ? entries[entries.length - 1].syncSeq!
                : current.syncSeq ?? 0,
            salt,
          };
        },
        { readConcern: { level: "snapshot" } },
      );
    } finally {
      await session.endSession();
    }
  });
