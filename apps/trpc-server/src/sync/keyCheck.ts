import { ORPCError } from "@orpc/server";
import {
  base64Schema,
  type KeyCheck,
  keyCheckSchema,
} from "common/sync/schemas.ts";
import { Binary, type MongoClient, ObjectId } from "mongodb";
import { z } from "zod";
import { sessionProcedure } from "../index.ts";
import type { KeyCheckDocument, UserDocument } from "./userWrite.ts";

/**
 * A check as the database has it. Only for a write that also writes or matches
 * the salt of the key it was made with, because it doesn't say which that is.
 */
export function toKeyCheckDocument({
  ciphertext,
  iv,
}: KeyCheck): KeyCheckDocument {
  return {
    ciphertext: new Binary(Buffer.from(ciphertext, "base64")),
    iv: new Binary(Buffer.from(iv, "base64")),
  };
}

/**
 * The user's salt and key check, or null for one that they don't have. They are
 * read at once, so they belong together. Any session may ask, also one from before a
 * password change: that is how such a device learns of the new salt.
 */
export const getKeyCheck = sessionProcedure.handler(({ context }) =>
  readKeyCheck(context.mongoClient, context.user.id),
);

/**
 * Stores a check for an account from before there were any, unless it has one by
 * now. Returns what getKeyCheck does, so the check may
 * be another device's.
 */
export const addKeyCheck = sessionProcedure
  .input(z.object({ salt: base64Schema, keyCheck: keyCheckSchema }))
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const salt = new Binary(Buffer.from(input.salt, "base64"));

    // One operation, so that no password change gets in between, and only the
    // first of two devices stores its own. `null` also matches a missing field.
    await usersOf(mongoClient).updateOne(
      { _id: new ObjectId(user.id), salt, keyCheck: null },
      {
        $set: {
          keyCheck: toKeyCheckDocument(input.keyCheck),
          updatedAt: new Date(),
        },
      },
    );

    const current = await readKeyCheck(mongoClient, user.id);
    if (current.salt !== salt.toString("base64")) {
      throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
    }
    return current;
  });

const usersOf = (mongoClient: MongoClient) =>
  mongoClient.db().collection<UserDocument>("User");

async function readKeyCheck(
  mongoClient: MongoClient,
  userId: string,
): Promise<{ salt: string | null; keyCheck: KeyCheck | null }> {
  const user = await usersOf(mongoClient).findOne(
    { _id: new ObjectId(userId) },
    { projection: { salt: 1, keyCheck: 1 } },
  );
  if (!user) throw new Error(`No user ${userId}`);

  const { salt, keyCheck } = user;
  return {
    salt: salt?.toString("base64") ?? null,
    keyCheck: keyCheck
      ? {
          ciphertext: keyCheck.ciphertext.toString("base64"),
          iv: keyCheck.iv.toString("base64"),
        }
      : null,
  };
}
