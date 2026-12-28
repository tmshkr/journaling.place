import { randomUUID } from "node:crypto";
import { JournalStatus } from "@prisma/client";
import { ORPCError } from "@orpc/server";
import { Binary, ObjectId } from "mongodb";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";
import { stamped } from "../sync/stamp.ts";
import { userWrite } from "../sync/userWrite.ts";

export const updatePassword = authorizedProcedure
  .input(
    z.object({
      salt: bytesSchema,
      journals: z.array(
        z.object({
          id: z.string(),
          ciphertext: bytesSchema,
          iv: bytesSchema,
        })
      ),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { salt, journals: reencrypted } = input;

    // The new salt and the re-encrypted journals must be saved together.
    // If only the salt were saved, the journals would stay encrypted with
    // the old key, and the new password could no longer decrypt them.
    try {
      await userWrite(
        mongoClient,
        user.id,
        "legacy",
        async ({ session, journals, users, user, nextSeq }) => {
          const ids = reencrypted.map(({ id }) => new ObjectId(id));

          // An entry the client left out would stay encrypted with the old
          // key, and nothing could decrypt it once the salt is replaced.
          const missing = await journals.countDocuments(
            {
              authorId: user._id,
              status: { $ne: JournalStatus.DELETED },
              _id: { $nin: ids },
            },
            { session }
          );
          if (missing) {
            throw new Error(`${missing} journals were not re-encrypted`);
          }

          await users.updateOne(
            { _id: user._id },
            {
              $set: {
                salt: new Binary(Buffer.from(salt.data)),
                updatedAt: new Date(),
              },
            },
            { session }
          );

          // Without the deleted ones, which mustn't get their text back.
          const entries = await journals
            .find(
              {
                _id: { $in: ids },
                authorId: user._id,
                status: { $ne: JournalStatus.DELETED },
              },
              { session }
            )
            .toArray();
          const byId = new Map(
            entries.map((entry) => [entry._id.toString(), entry])
          );

          for (const { id, ciphertext, iv } of reencrypted) {
            const entry = byId.get(id);
            if (!entry) continue;

            await journals.updateOne(
              { _id: entry._id },
              {
                $set: stamped(
                  {
                    ciphertext: new Binary(Buffer.from(ciphertext.data)),
                    iv: new Binary(Buffer.from(iv.data)),
                    syncSeq: nextSeq(),
                    contentId: entry.contentId ?? randomUUID(),
                  },
                  entry
                ),
                $inc: { version: 1 },
              },
              { session }
            );
          }
        }
      );
      console.log("Updated password for user", user.id);
    } catch (error) {
      if (error instanceof ORPCError) throw error;
      console.error(`Password update failed for user ${user.id}:`, error);
      // Tell the client, so it keeps using the old key and salt.
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "Password update failed",
        cause: error,
      });
    }

    return "OK";
  });
