import { z } from "zod";
import { JournalStatus } from "@prisma/client";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";

export const updateJournal = authorizedProcedure
  .input(
    z.object({
      id: z.string(),
      ciphertext: bytesSchema,
      iv: bytesSchema,
    })
  )
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { id, ciphertext, iv } = input;

    await prisma.journal.update({
      where: {
        id_authorId: {
          id,
          authorId: user.id,
        },
        // A late save, such as from another tab, would put the text back.
        status: { not: JournalStatus.DELETED },
      },
      data: {
        ciphertext: Buffer.from(ciphertext.data),
        iv: Buffer.from(iv.data),
      },
    });
  });
