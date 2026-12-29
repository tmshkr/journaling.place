import { ORPCError } from "@orpc/server";
import { JournalStatus } from "@prisma/client";
import { changePasswordSchema } from "common/sync/schemas.ts";
import { Binary, ObjectId } from "mongodb";
import { sessionProcedure } from "../index.ts";
import { toKeyCheckDocument } from "./keyCheck.ts";
import { stamped } from "./numbering.ts";
import { userWrite } from "./userWrite.ts";

/**
 * Replaces the user's salt, the check of their key and the text of every entry,
 * encrypted with the new key, in one transaction. Each entry keeps its
 * contentId, because its text is the same. Returns the checkpoint that includes
 * the new versions.
 */
export const changePassword = sessionProcedure
  .input(changePasswordSchema)
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { salt, newSalt, keyCheck, checkpoint, entries } = input;
    // The bytes, because more than one base64 text can stand for the same ones.
    const newSaltBytes = Buffer.from(newSalt, "base64");
    if (newSaltBytes.equals(Buffer.from(salt, "base64"))) {
      throw new ORPCError("BAD_REQUEST", {
        message: "The new salt is the old one",
      });
    }

    return userWrite(
      mongoClient,
      user.id,
      { salt },
      async ({ session, journals, users, user, nextSeq }) => {
        // The device may not have these versions, so it can't have
        // re-encrypted them. This includes what userWrite has just numbered.
        const newer = await journals.findOne(
          { authorId: user._id, syncSeq: { $gt: checkpoint } },
          { session, projection: { _id: 1 } },
        );
        // A checkpoint past the user's last number is from before the database
        // was restored, so the device's entries may not be these.
        if (newer || checkpoint > (user.syncSeq ?? 0)) {
          throw new ORPCError("CONFLICT", {
            data: { reason: "OUT_OF_DATE" },
          });
        }

        const ids = entries.map(({ id }) => new ObjectId(id));
        const undeleted = {
          authorId: user._id,
          status: { $ne: JournalStatus.DELETED },
        };
        // An entry left out would stay encrypted with the old key, and nothing
        // could decrypt it once the salt is replaced.
        const missing = await journals.countDocuments(
          { ...undeleted, ciphertext: { $ne: null }, _id: { $nin: ids } },
          { session },
        );
        const found = await journals
          .find(
            { ...undeleted, _id: { $in: ids } },
            { session, projection: { status: 1 } },
          )
          .toArray();
        // Fewer are found if an id is repeated, or isn't an entry of this user
        // that can have text.
        if (missing || found.length !== ids.length) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Every entry that has text is needed, each once",
          });
        }

        const newSaltBinary = new Binary(newSaltBytes);
        await users.updateOne(
          { _id: user._id },
          {
            $set: {
              salt: newSaltBinary,
              keyCheck: toKeyCheckDocument(newSaltBinary, keyCheck),
              // Old clients don't say which key they used.
              legacyWritesBlocked: true,
              updatedAt: new Date(),
            },
          },
          { session },
        );

        const byId = new Map(
          found.map((entry) => [entry._id.toString(), entry]),
        );
        let latest = user.syncSeq ?? 0;
        const updates = entries.map(({ id, ciphertext, iv }) => {
          latest = nextSeq();
          const fields = {
            ciphertext: new Binary(Buffer.from(ciphertext, "base64")),
            iv: new Binary(Buffer.from(iv, "base64")),
            syncSeq: latest,
          };
          return {
            updateOne: {
              filter: { _id: new ObjectId(id) },
              update: {
                $set: stamped(fields, byId.get(id)),
                $inc: { version: 1 },
              },
            },
          };
        });
        // bulkWrite refuses an empty list.
        if (updates.length) await journals.bulkWrite(updates, { session });

        return { checkpoint: latest };
      },
    );
  });
