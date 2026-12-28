import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { bytesSchema } from "../bytes.ts";
import { authorizedProcedure } from "../index.ts";

export const setSalt = authorizedProcedure
  .input(
    z.object({
      salt: bytesSchema,
    })
  )
  .handler(async ({ context, input }) => {
    const { user, prisma } = context;
    const { salt } = input;

    if (user.salt) {
      throw new ORPCError("BAD_REQUEST", {
        message: "User already has salt.",
      });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { salt: Buffer.from(salt.data) },
    });

    return "OK";
  });
