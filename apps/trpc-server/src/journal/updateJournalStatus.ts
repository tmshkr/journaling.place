import { z } from "zod";
import { authorizedProcedure } from "../index.ts";
import { JournalStatus } from "@prisma/client";
import { ORPCError } from "@orpc/server";

export const updateJournalStatus = authorizedProcedure
  .input(
    z.object({
      id: z.string(),
      status: z.enum([
        JournalStatus.ACTIVE,
        JournalStatus.DELETED,
        JournalStatus.TRASHED,
      ]),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { id, status } = input;

    const journal = await prisma.journal.findUniqueOrThrow({
      where: {
        id_authorId: {
          id,
          authorId: user.id,
        },
      },
    });

    if (journal.status === JournalStatus.DELETED) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Cannot update deleted journal",
      });
    }

    if (
      journal.status === JournalStatus.ACTIVE &&
      input.status === JournalStatus.DELETED
    ) {
      throw new ORPCError("BAD_REQUEST", {
        message: "Cannot delete active journal",
      });
    }

    const updateJournal = await prisma.journal.update({
      where: {
        id_authorId: {
          id,
          authorId: user.id,
        },
      },
      data:
        status === JournalStatus.DELETED
          ? { status, ciphertext: null, iv: null, promptId: null }
          : { status },
    });

    return { id: updateJournal.id, status: updateJournal.status };
  });
