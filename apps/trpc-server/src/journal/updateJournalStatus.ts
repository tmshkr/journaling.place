import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { JournalStatus } from "@prisma/client";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { authorizedProcedure } from "../index.ts";
import { stamped } from "../sync/numbering.ts";
import { userWrite } from "../sync/userWrite.ts";

export const updateJournalStatus = authorizedProcedure
  .input(
    z.object({
      id: z.string(),
      status: z.enum([
        JournalStatus.ACTIVE,
        JournalStatus.DELETED,
        JournalStatus.TRASHED,
      ]),
    })
  )
  .handler(async ({ context, input }) => {
    const { user, mongoClient } = context;
    const { id, status } = input;

    await userWrite(
      mongoClient,
      user.id,
      { legacySalt: user.salt },
      async ({ session, journals, user, nextSeq }) => {
        const entry = await journals.findOne(
          { _id: new ObjectId(id), authorId: user._id },
          { session }
        );
        if (!entry) throw new Error(`No entry ${id}`);

        if (entry.status === JournalStatus.DELETED) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Cannot update deleted journal",
          });
        }

        if (
          entry.status === JournalStatus.ACTIVE &&
          status === JournalStatus.DELETED
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Cannot delete active journal",
          });
        }

        const now = new Date();
        const fields = {
          status,
          updatedAt: now,
          syncSeq: nextSeq(),
          // The text is the same, so only an entry without an id gets one.
          contentId: entry.contentId ?? randomUUID(),
        };
        await journals.updateOne(
          { _id: entry._id },
          {
            ...(status === JournalStatus.DELETED
              ? {
                  $set: stamped(fields),
                  $unset: {
                    ciphertext: "",
                    iv: "",
                    stampedIv: "",
                    promptId: "",
                  },
                }
              : status === JournalStatus.TRASHED
              ? {
                  $set: stamped(
                    {
                      ...fields,
                      // Trashing again keeps the first time. An active entry
                      // can have a trashedAt left by older code.
                      trashedAt:
                        (entry.status === JournalStatus.TRASHED &&
                          entry.trashedAt) ||
                        now,
                    },
                    entry,
                  ),
                }
              : { $set: stamped(fields, entry), $unset: { trashedAt: "" } }),
            $inc: { version: 1 },
          },
          { session }
        );
      }
    );

    return { id, status };
  });
