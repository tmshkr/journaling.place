import type { PrismaClient } from "common/prisma/generated/client.ts";
import type { Db } from "mongodb";
import { readBatches } from "./readBatches.ts";
import { rowsOf } from "./rows.ts";
import { tables } from "./tables.ts";

/** In ms. It has to be longer than the whole copy can take. */
const TIMEOUT_MS = 6 * 60 * 60 * 1000;

/** An error whose message has nothing from the data, so it can be printed. */
export class CopyError extends Error {}

/**
 * Copies everything to an empty, migrated Postgres, in one transaction: if it
 * fails, nothing is left there, and it can be run again.
 *
 * @throws {CopyError} If Postgres isn't empty or refuses something.
 */
export async function copy({
  mongo,
  prisma,
}: {
  mongo: Db;
  prisma: PrismaClient;
}): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      for (const { name } of tables) {
        const count = await rowsOf(tx, name).count();
        if (count) {
          throw new CopyError(
            `Postgres isn't empty: ${name} has ${count} rows`,
          );
        }
      }
      for (const table of tables) {
        try {
          for await (const batch of readBatches({ mongo, table })) {
            const data = batch.map(({ row }) => row);
            await rowsOf(tx, table.name).createMany({ data });
          }
        } catch (cause) {
          throw new CopyError(`Couldn't copy ${table.name}`, { cause });
        }
      }
    },
    { timeout: TIMEOUT_MS, maxWait: 30_000 },
  );
}
