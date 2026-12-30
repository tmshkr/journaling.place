import { randomBytes, randomUUID } from "node:crypto";
import { createId } from "../ids.ts";
import type { Prisma, PrismaClient } from "./generated/client.ts";

/** Makes the rows that tests start from. For tests only. */
export function testRows(prisma: PrismaClient) {
  return {
    createUser: (fields: Partial<Prisma.UserUncheckedCreateInput> = {}) =>
      prisma.user.create({
        data: {
          id: createId(),
          email: `${randomUUID()}@journaling.place`,
          emailNotifications: [],
          ...fields,
        },
      }),

    /** An entry with the author's next number, inserted without a userWrite. */
    async insertJournal(
      authorId: string,
      fields: Partial<Prisma.JournalUncheckedCreateInput> = {},
    ) {
      const { syncSeq } = await prisma.user.update({
        where: { id: authorId },
        data: { syncSeq: { increment: 1 } },
      });
      return prisma.journal.create({
        data: {
          id: createId(),
          authorId,
          ciphertext: new Uint8Array(randomBytes(16)),
          iv: new Uint8Array(randomBytes(12)),
          version: 1,
          syncSeq,
          contentId: randomUUID(),
          ...fields,
        },
      });
    },
  };
}
