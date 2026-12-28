import { randomUUID } from "node:crypto";
import { JournalStatus } from "@prisma/client";
import { Binary, ObjectId } from "mongodb";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";
import { stamped } from "../sync/numbering.ts";
import { userWrite } from "../sync/userWrite.ts";

export const updateJournal = authorizedProcedure
  .input(
    z.object({
      id: z.string(),
      ciphertext: bytesSchema,
      iv: bytesSchema,
    })
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { id, ciphertext, iv } = input;

    await userWrite(
      mongoClient,
      user.id,
      { legacySalt: user.salt },
      async ({ session, journals, user, nextSeq }) => {
        const entry = await journals.findOne(
          {
            _id: new ObjectId(id),
            authorId: user._id,
            // A late save, such as from another tab, would put the text back.
            status: { $ne: JournalStatus.DELETED },
          },
          { session }
        );
        if (!entry) throw new Error(`No entry ${id} to save to`);

        await journals.updateOne(
          { _id: entry._id },
          {
            $set: stamped(
              {
                ciphertext: new Binary(Buffer.from(ciphertext.data)),
                iv: new Binary(Buffer.from(iv.data)),
                updatedAt: new Date(),
                syncSeq: nextSeq(),
                contentId: randomUUID(),
              },
              entry
            ),
            $inc: { version: 1 },
          },
          { session }
        );
      }
    );
  });
