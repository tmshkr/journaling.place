import { randomUUID } from "node:crypto";
import { JournalStatus } from "@prisma/client";
import { ORPCError } from "@orpc/server";
import { Binary, ObjectId } from "mongodb";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";
import { stamped } from "../sync/numbering.ts";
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
        { legacySalt: user.salt },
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
              // It was made with the old key, and this client sends no new one.
              $unset: { keyCheck: "" },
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
              { session, projection: { status: 1, contentId: 1 } }
            )
            .toArray();
          const byId = new Map(
            entries.map((entry) => [entry._id.toString(), entry])
          );

          const updates = reencrypted.flatMap(({ id, ciphertext, iv }) => {
            // As the database writes it, which may not be how it was sent.
            const entry = byId.get(new ObjectId(id).toHexString());
            if (!entry) return [];

            const fields = {
              ciphertext: new Binary(Buffer.from(ciphertext.data)),
              iv: new Binary(Buffer.from(iv.data)),
              syncSeq: nextSeq(),
              contentId: entry.contentId ?? randomUUID(),
            };
            return {
              updateOne: {
                filter: { _id: entry._id },
                update: { $set: stamped(fields, entry), $inc: { version: 1 } },
              },
            };
          });
          // bulkWrite refuses an empty list.
          if (updates.length) await journals.bulkWrite(updates, { session });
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
