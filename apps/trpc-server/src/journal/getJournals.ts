import { z } from "zod";
import { authorizedProcedure } from "../index.ts";

// The next sync starts this long before the current one, so it includes entries
// that were still being saved while this one read the database. The client can
// safely get an entry twice.
const SYNC_OVERLAP = 10 * 1000;

export const getJournals = authorizedProcedure
  .input(
    z.object({
      cursor: z.string().optional(),
      ts: z.number().optional(),
    })
  )
  .query(async ({ ctx, input }) => {
    const { user, prisma } = ctx;
    const { cursor, ts } = input;
    const take = 100;
    const nextTs = Date.now() - SYNC_OVERLAP;

    const journals = await prisma.journal.findMany({
      where: {
        authorId: user.id,
        updatedAt: {
          gt: ts ? new Date(ts) : undefined,
        },
      },
      take,
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      orderBy: { updatedAt: "desc" },
      include: {
        prompt: {
          select: {
            id: true,
            text: true,
          },
        },
      },
    });

    return {
      journals,
      ts: nextTs,
      nextCursor:
        journals.length === take ? journals[journals.length - 1].id : undefined,
    };
  });
