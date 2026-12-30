import { isDeepStrictEqual } from "node:util";
import type { PrismaClient } from "common/prisma/generated/client.ts";
import type { Db } from "mongodb";
import { readBatches } from "./readBatches.ts";
import { rowsOf } from "./rows.ts";
import { type Problem, tables } from "./tables.ts";

/**
 * Reads both databases again, and finds every row that isn't in both or that
 * differs in any column.
 */
export async function compare({
  mongo,
  prisma,
}: {
  mongo: Db;
  prisma: PrismaClient;
}): Promise<Problem[]> {
  const problems: Problem[] = [];
  for (const table of tables) {
    const rows = rowsOf(prisma, table.name);
    const report = (id: string, reason: string) =>
      problems.push({ table: table.name, id, reason });

    const inMongo = new Set<string>();
    for await (const batch of readBatches({ mongo, table })) {
      const ids = batch.map(({ row }) => row.id);
      const copies = await rows.findMany({ where: { id: { in: ids } } });
      const copyById = new Map(copies.map((copy) => [copy.id, copy]));
      for (const { row } of batch) {
        inMongo.add(row.id);
        const copy = copyById.get(row.id);
        if (!copy) {
          report(row.id, "it's only in MongoDB");
          continue;
        }
        // Of both, so that a column that isn't copied shows too.
        const columns = Object.keys({ ...row, ...copy });
        const different = columns.filter(
          (name) => !isSame(row[name], copy[name]),
        );
        if (different.length) {
          report(row.id, `it differs in ${different.join(", ")}`);
        }
      }
    }

    for (const { id } of await rows.findMany({ select: { id: true } })) {
      if (!inMongo.has(id)) report(id, "it's only in Postgres");
    }
  }
  return problems;
}

function isSame(one: unknown, other: unknown) {
  if (one instanceof Uint8Array && other instanceof Uint8Array) {
    return Buffer.compare(one, other) === 0;
  }
  return isDeepStrictEqual(one, other);
}
