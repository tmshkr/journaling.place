import { randomUUID } from "node:crypto";
import { Binary, ObjectId } from "mongodb";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";
import { stamped } from "../sync/numbering.ts";
import { userWrite } from "../sync/userWrite.ts";

export const createJournal = authorizedProcedure
  .input(
    z.object({
      ciphertext: bytesSchema,
      iv: bytesSchema,
      promptId: z.string().optional(),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { ciphertext, iv, promptId } = input;
    const _id = new ObjectId();

    await userWrite(
      mongoClient,
      user.id,
      { legacySalt: user.salt },
      async ({ session, journals, user, nextSeq }) => {
        const now = new Date();
        await journals.insertOne(
          stamped({
            _id,
            authorId: user._id,
            ...(promptId && { promptId: new ObjectId(promptId) }),
            ciphertext: new Binary(Buffer.from(ciphertext.data)),
            iv: new Binary(Buffer.from(iv.data)),
            status: "ACTIVE" as const,
            createdAt: now,
            updatedAt: now,
            version: 1,
            syncSeq: nextSeq(),
            contentId: randomUUID(),
          }),
          { session }
        );
      }
    );
    return { id: _id.toString() };
  });
