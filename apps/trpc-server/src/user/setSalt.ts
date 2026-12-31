import { ORPCError } from "@orpc/server";
import { keyCheckSchema } from "common/sync/schemas.ts";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";
import { toKeyCheckColumns } from "../sync/keyCheck.ts";

/**
 * Saves the salt of a new account, with the check of the key that was made with
 * it. Refused if the account has a salt already.
 */
export const setSalt = authorizedProcedure
  .input(
    z.object({
      salt: bytesSchema,
      keyCheck: keyCheckSchema,
    })
  )
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { salt, keyCheck } = input;

    // One statement, so that of two clients setting up at once, only one's salt
    // is kept, with its check.
    const { count } = await prisma.user.updateMany({
      where: { id: user.id, salt: null },
      data: {
        salt: new Uint8Array(salt.data),
        ...toKeyCheckColumns(keyCheck),
      },
    });
    if (!count) {
      throw new ORPCError("BAD_REQUEST", {
        message: "User already has salt.",
      });
    }

    return "OK";
  });
