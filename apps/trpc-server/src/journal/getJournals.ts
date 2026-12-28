import { z } from "zod";
import { withBytesJson } from "../bytes.ts";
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
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { cursor, ts } = input;
    const take = 100;
    const nextTs = Date.now() - SYNC_OVERLAP;
    const since = ts ? new Date(ts) : undefined;

    const journals = await prisma.journal.findMany({
      where: {
        authorId: user.id,
        // A pushed edit can have an updatedAt from before `ts`, and entries
        // from older code have no writtenAt.
        ...(since && {
          OR: [{ updatedAt: { gt: since } }, { writtenAt: { gt: since } }],
        }),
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
      journals: journals.map(withBytesJson),
      ts: nextTs,
      nextCursor:
        journals.length === take ? journals[journals.length - 1].id : undefined,
    };
  });
