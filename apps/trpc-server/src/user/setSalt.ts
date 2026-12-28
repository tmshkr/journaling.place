import { ORPCError } from "@orpc/server";
import { Binary, ObjectId } from "mongodb";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";
import type { UserDocument } from "../sync/userWrite.ts";

export const setSalt = authorizedProcedure
  .input(
    z.object({
      salt: bytesSchema,
    })
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { salt } = input;

    // One operation, so that of two clients setting up at once, only one's
    // salt is kept. `null` also matches a user without the field.
    const { matchedCount } = await mongoClient
      .db()
      .collection<UserDocument>("User")
      .updateOne(
        { _id: new ObjectId(user.id), salt: null },
        {
          $set: {
            salt: new Binary(Buffer.from(salt.data)),
            updatedAt: new Date(),
          },
        }
      );
    if (!matchedCount) {
      throw new ORPCError("BAD_REQUEST", {
        message: "User already has salt.",
      });
    }

    return "OK";
  });
