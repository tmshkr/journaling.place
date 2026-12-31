import { z } from "zod";
import { sessionProcedure } from "../index.ts";
import { toBase64, toSyncEntries } from "./toSyncEntries.ts";

/**
 * The most entries in a reply. Each can have 22 MiB of base64, and the reply is
 * one string, which Node can't make longer than 512 MiB.
 */
const MAX_PAGE = 20;

/** In ms. Prisma's own 5 seconds are too short for a page of large entries. */
const TIMEOUT_MS = 60_000;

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
    const { user, prisma } = context;
    const { after, limit } = input;

    return prisma.$transaction(
      async (tx) => {
        const current = await tx.user.findUnique({
          where: { id: user.id },
          select: { salt: true, syncSeq: true },
        });
        if (!current) throw new Error(`No user ${user.id}`);
        const latest = current.syncSeq;
        // A checkpoint past the user's last number is from before the database
        // was restored. Entries that the device doesn't have may have got any
        // of the numbers since then, so it gets all of them.
        const from = after > latest ? 0 : after;
        const entries = await tx.journal.findMany({
          where: { authorId: user.id, syncSeq: { gt: from } },
          orderBy: { syncSeq: "asc" },
          take: limit,
        });

        const salt = toBase64(current.salt);
        // A full page may not be the last one.
        const isLast = entries.length < limit;
        return {
          entries: await toSyncEntries(tx, entries, salt),
          checkpoint: isLast ? latest : entries[entries.length - 1].syncSeq,
          isLast,
          salt,
        };
      },
      // One snapshot, so that the salt, the checkpoint and the entries belong
      // together.
      {
        isolationLevel: "RepeatableRead",
        timeout: TIMEOUT_MS,
        maxWait: TIMEOUT_MS,
      },
    );
  });
