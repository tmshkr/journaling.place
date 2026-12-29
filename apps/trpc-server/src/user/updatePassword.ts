import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { publicProcedure } from "../index.ts";

/**
 * Refuses the password change of a tab with an older version of the app, and
 * changes nothing. Such a tab doesn't say which versions it has re-encrypted, so
 * its change could write an older text over an edit from another device. A second
 * one, with the old key, could go on saving after it.
 *
 * The tab keeps its key, tells the user that the password couldn't be updated,
 * and only logs this message. The code isn't UNAUTHORIZED, because the session is
 * fine.
 *
 * @throws ORPCError always.
 */
export const updatePassword = publicProcedure
  .input(z.unknown())
  .handler((): never => {
    throw new ORPCError("FORBIDDEN", {
      message:
        "Your password wasn't changed. Reload the page, and try again there.",
    });
  });
