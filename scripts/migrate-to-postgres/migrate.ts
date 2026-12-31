import type { PrismaClient } from "common/prisma/generated/client.ts";
import type { Db } from "mongodb";
import { compare } from "./compare.ts";
import { copy, CopyError } from "./copy.ts";
import { findProblems } from "./findProblems.ts";
import { type Problem, tables } from "./tables.ts";

/**
 * Checks the data in MongoDB, copies it to Postgres, and compares both. It
 * stops at the first of these that finds something. It logs only counts, ids,
 * reasons and times, never what a user wrote, a salt, a token or an address.
 *
 * @returns Whether everything was copied and is the same.
 */
export async function migrate({
  mongo,
  prisma,
  log,
}: {
  mongo: Db;
  prisma: PrismaClient;
  log: (line: string) => void;
}): Promise<boolean> {
  async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
    const start = Date.now();
    log(`${name}…`);
    const result = await run();
    log(`${name}: took ${((Date.now() - start) / 1000).toFixed(1)} s`);
    return result;
  }
  function isFine(problems: Problem[]) {
    for (const { table, id, reason } of problems) {
      log(`  ${table} ${id}: ${reason}`);
    }
    log(
      problems.length ? `Found ${problems.length} problems` : "Found nothing",
    );
    return !problems.length;
  }

  try {
    await logCounts({ mongo, log });
    if (
      !isFine(await step("Checking", () => findProblems({ mongo, prisma })))
    ) {
      return false;
    }
    await step("Copying", () => copy({ mongo, prisma }));
    return isFine(await step("Comparing", () => compare({ mongo, prisma })));
  } catch (error) {
    log(describe(error));
    return false;
  }
}

async function logCounts({
  mongo,
  log,
}: {
  mongo: Db;
  log: (line: string) => void;
}) {
  const names = tables.map(({ name }) => name);
  for (const name of names) {
    log(`${name}: ${await mongo.collection(name).countDocuments()}`);
  }
  const others = await mongo.listCollections({}, { nameOnly: true }).toArray();
  for (const { name } of others) {
    if (names.includes(name)) continue;
    log(
      `Not copied: ${name} (${await mongo.collection(name).countDocuments()})`,
    );
  }
}

// The message of any other error can quote the row that it's about.
function describe(error: unknown): string {
  if (!(error instanceof Error)) return "Failed";
  const { code } = error as { code?: unknown };
  const summary =
    error instanceof CopyError
      ? error.message
      : [error.name, code].filter(Boolean).join(" ");
  return error.cause ? `${summary}: ${describe(error.cause)}` : summary;
}
