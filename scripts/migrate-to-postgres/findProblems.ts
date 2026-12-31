import type { PrismaClient } from "common/prisma/generated/client.ts";
import type { Db } from "mongodb";
import { readBatches } from "./readBatches.ts";
import { type Problem, type Row, tables } from "./tables.ts";

/**
 * Finds every document in MongoDB that Postgres wouldn't take, or that a device
 * could miss after the move. Nothing is written.
 */
export async function findProblems({
  mongo,
}: {
  mongo: Db;
  prisma: PrismaClient;
}): Promise<Problem[]> {
  const problems: Problem[] = [];
  /** Each user's latest number, by their id. */
  const latest = new Map<string, number>();
  const promptIds = new Set<string>();

  function checkReferences(name: string, row: Row): string[] {
    const reasons: string[] = [];
    const owner = (row.userId ?? row.authorId) as string | undefined;
    if (owner && !latest.has(owner)) reasons.push("its user is gone");
    if (row.promptId && !promptIds.has(row.promptId as string)) {
      reasons.push("its prompt is gone");
    }
    if (name === "Journal" && (row.syncSeq as number) > latest.get(owner!)!) {
      reasons.push("its syncSeq is higher than its user's");
    }
    return reasons;
  }

  for (const table of tables) {
    const seen = new Set<string>();
    for await (const batch of readBatches({ mongo, table })) {
      for (const { row, reasons } of batch) {
        if (table.name === "User") latest.set(row.id, row.syncSeq as number);
        if (table.name === "Prompt") promptIds.add(row.id);

        reasons.push(...checkReferences(table.name, row));
        for (const columns of table.unique) {
          const values = columns.map((name) => row[name]);
          if (values.includes(undefined)) continue;
          const key = JSON.stringify([columns, values]);
          if (seen.has(key)) {
            reasons.push(`another one has the same ${columns.join(" and ")}`);
          }
          seen.add(key);
        }

        for (const reason of reasons) {
          problems.push({ table: table.name, id: row.id, reason });
        }
      }
    }
  }
  return problems;
}
