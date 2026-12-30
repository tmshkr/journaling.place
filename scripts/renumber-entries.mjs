// Gives every entry a new number after a backup of the database was restored.
// See "After restoring a backup" in pulumi/README.md.
//
//   node scripts/renumber-entries.mjs <how much to raise the numbers by>
import { argv } from "node:process";
import { fileURLToPath } from "node:url";
import { prisma } from "../packages/common/prisma/client.ts";

/** In ms. It writes every entry in the database, twice. */
const TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Raises the number of every entry, so that each is higher than any that a
 * device can have from before the restore, and every device pulls all of them
 * again. Run it before the app uses the restored database.
 *
 * @param {object} options
 * @param {import("../packages/common/prisma/generated/client.ts").PrismaClient} options.prisma
 * @param {number} options.raiseBy More than any user has written since the
 *   backup was made, those entries included that earlier restores renumbered.
 * @throws {Error} If `raiseBy` isn't a whole number above 0.
 */
export async function renumberEntries({ prisma, raiseBy }) {
  if (!Number.isInteger(raiseBy) || raiseBy < 1) {
    throw new Error("Say by how much to raise them: a whole number above 0");
  }
  await prisma.$transaction(
    async (tx) => {
      // Below zero first, or an entry could get the number of one that wasn't
      // raised yet, which has to be unique at any moment.
      await tx.$executeRaw`
        UPDATE "Journal" SET "syncSeq" = -("syncSeq" + ${raiseBy}::int)`;
      await tx.$executeRaw`UPDATE "Journal" SET "syncSeq" = -"syncSeq"`;
      await tx.$executeRaw`
        UPDATE "User" SET "syncSeq" = "syncSeq" + ${raiseBy}::int`;
    },
    { timeout: TIMEOUT_MS },
  );
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await renumberEntries({ prisma, raiseBy: Number(argv[2]) });
    console.log(`Renumbered ${await prisma.journal.count()} entries`);
  } finally {
    await prisma.$disconnect();
  }
}
