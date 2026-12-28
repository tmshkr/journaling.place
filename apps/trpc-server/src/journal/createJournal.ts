import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";

export const createJournal = authorizedProcedure
  .input(
    z.object({
      ciphertext: bytesSchema,
      iv: bytesSchema,
      promptId: z.string().optional(),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { ciphertext, iv, promptId } = input;

    const { id } = await prisma.journal.create({
      data: {
        promptId: promptId ? promptId : undefined,
        authorId: user.id,
        ciphertext: Buffer.from(ciphertext.data),
        iv: Buffer.from(iv.data),
      },
    });
    return { id };
  });
