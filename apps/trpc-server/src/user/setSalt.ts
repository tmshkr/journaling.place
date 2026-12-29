import { ORPCError } from "@orpc/server";
import { keyCheckSchema } from "common/sync/schemas.ts";
import { Binary, ObjectId } from "mongodb";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";
import { toKeyCheckDocument } from "../sync/keyCheck.ts";
import type { UserDocument } from "../sync/userWrite.ts";

/**
 * Saves the salt of a new account, with the check of the key that was made with
 * it. Refused if the account has a salt already.
 */
export const setSalt = authorizedProcedure
  .input(
    z.object({
      salt: bytesSchema,
      // Tabs with an older version of the app send none.
      keyCheck: keyCheckSchema.optional(),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { salt, keyCheck } = input;

    // One operation, so that of two clients setting up at once, only one's
    // salt is kept, with its check. `null` also matches a user without the field.
    const { matchedCount } = await mongoClient
      .db()
      .collection<UserDocument>("User")
      .updateOne(
        { _id: new ObjectId(user.id), salt: null },
        {
          $set: {
            salt: new Binary(Buffer.from(salt.data)),
            ...(keyCheck && { keyCheck: toKeyCheckDocument(keyCheck) }),
            updatedAt: new Date(),
          },
          // A check that isn't for this salt would refuse the right password.
          ...(!keyCheck && { $unset: { keyCheck: "" as const } }),
        }
      );
    if (!matchedCount) {
      throw new ORPCError("BAD_REQUEST", {
        message: "User already has salt.",
      });
    }

    return "OK";
  });
