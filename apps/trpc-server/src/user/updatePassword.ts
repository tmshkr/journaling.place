import { JournalStatus } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";

export const updatePassword = authorizedProcedure
  .input(
    z.object({
      salt: z.object({
        type: z.string().regex(/Buffer/),
        data: z.array(z.number()),
      }),
      journals: z.array(
        z.object({
          id: z.string(),
          ciphertext: z.object({
            type: z.string().regex(/Buffer/),
            data: z.array(z.number()),
          }),
          iv: z.object({
            type: z.string().regex(/Buffer/),
            data: z.array(z.number()),
          }),
        })
      ),
    })
  )
  .mutation(async ({ ctx, input }) => {
    const { user, mongoClient } = ctx;
    const { salt, journals } = input;
    const userId = new ObjectId(user.id);

    // The new salt and the re-encrypted journals must be saved together.
    // If only the salt were saved, the journals would stay encrypted with
    // the old key, and the new password could no longer decrypt them.
    // Every write passes `session`, so it is part of the transaction.
    const session = mongoClient.startSession();
    try {
      await session.withTransaction(async () => {
        // An entry the client left out would stay encrypted with the old key,
        // and nothing could decrypt it once the salt is replaced.
        const missing = await mongoClient
          .db()
          .collection("Journal")
          .countDocuments(
            {
              authorId: userId,
              status: { $ne: JournalStatus.DELETED },
              _id: { $nin: journals.map(({ id }) => new ObjectId(id)) },
            },
            { session }
          );
        if (missing) {
          throw new Error(`${missing} journals were not re-encrypted`);
        }

        await mongoClient
          .db()
          .collection("User")
          .updateOne(
            { _id: userId },
            { $set: { salt: Buffer.from(salt.data), updatedAt: new Date() } },
            { session }
          );

        if (journals.length) {
          await mongoClient
            .db()
            .collection("Journal")
            .bulkWrite(
              journals.map((journal) => ({
                updateOne: {
                  filter: { _id: new ObjectId(journal.id), authorId: userId },
                  update: {
                    $set: {
                      ciphertext: Buffer.from(journal.ciphertext.data),
                      iv: Buffer.from(journal.iv.data),
                    },
                  },
                },
              })),
              { session }
            );
        }
      });
      console.log("Updated password for user", user.id);
    } catch (error) {
      console.error(`Password update failed for user ${user.id}:`, error);
      // Tell the client, so it keeps using the old key and salt.
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Password update failed",
        cause: error,
      });
    } finally {
      await session.endSession();
    }

    return "OK";
  });
