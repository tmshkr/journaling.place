import { ORPCError } from "@orpc/server";
import type { PrismaClient, User } from "common/prisma/generated/client.ts";
import {
  base64Schema,
  type KeyCheck,
  keyCheckSchema,
} from "common/sync/schemas.ts";
import { z } from "zod";
import { fromBase64 } from "../bytes.ts";
import { sessionProcedure } from "../index.ts";
import { toBase64 } from "./toSyncEntries.ts";

/**
 * A check as the database has it. Only for a write that also writes or matches
 * the salt of the key it was made with, because it doesn't say which that is.
 */
export function toKeyCheckColumns({ ciphertext, iv }: KeyCheck) {
  return {
    keyCheckCiphertext: fromBase64(ciphertext),
    keyCheckIv: fromBase64(iv),
  } satisfies Partial<User>;
}

/**
 * The user's salt and key check, or null for one that they don't have. They are
 * read at once, so they belong together. Any session may ask, also one from
 * before a password change: that is how such a device learns of the new salt.
 */
export const getKeyCheck = sessionProcedure.handler(({ context }) =>
  readKeyCheck(context.prisma, context.user.id),
);

/**
 * Stores a check for an account from before there were any, unless it has one by
 * now. Returns what getKeyCheck does, so the check may be another device's.
 */
export const addKeyCheck = sessionProcedure
  .input(z.object({ salt: base64Schema, keyCheck: keyCheckSchema }))
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const salt = fromBase64(input.salt);

    // One statement, so that no password change gets in between, and only the
    // first of two devices stores its own.
    await prisma.user.updateMany({
      where: { id: user.id, salt, keyCheckCiphertext: null },
      data: toKeyCheckColumns(input.keyCheck),
    });

    const current = await readKeyCheck(prisma, user.id);
    // The bytes, because more than one base64 text can stand for the same ones.
    if (current.salt !== toBase64(salt)) {
      throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
    }
    return current;
  });

async function readKeyCheck(
  prisma: PrismaClient,
  userId: string,
): Promise<{ salt: string | null; keyCheck: KeyCheck | null }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { salt: true, keyCheckCiphertext: true, keyCheckIv: true },
  });
  if (!user) throw new Error(`No user ${userId}`);

  const { salt, keyCheckCiphertext, keyCheckIv } = user;
  return {
    salt: toBase64(salt),
    keyCheck:
      keyCheckCiphertext && keyCheckIv
        ? { ciphertext: toBase64(keyCheckCiphertext), iv: toBase64(keyCheckIv) }
        : null,
  };
}
