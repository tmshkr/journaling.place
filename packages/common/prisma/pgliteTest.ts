import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { PrismaClient } from "./generated/client.ts";
import { testRows } from "./testRows.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * A database for one test file, which is emptied after each test: Postgres
 * itself, in this process, with the real migrations. For tests only.
 *
 * It has a single connection, so it can't show how writes wait for each other.
 * What needs that is tested on a real server, in a `*.postgres.test.ts` file.
 */
export function createPgliteTest() {
  let database: PGlite;
  // Postgres and the test share a thread, also with a busy image build.
  vi.setConfig({ testTimeout: 20_000 });
  const prisma = new PrismaClient({
    adapter: {
      provider: "postgres",
      adapterName: "pglite-prisma-adapter",
      connect: async () => new PrismaPGlite(database).connect() as any,
    },
  });

  beforeAll(async () => {
    database = await loadMigrated();
    // The first query takes seconds on a busy computer, which would count
    // against the first test.
    await prisma.user.count();
  }, 60_000);

  afterEach(async () => {
    await database.exec(`
      DO $$ BEGIN
        EXECUTE (
          SELECT 'TRUNCATE ' || string_agg(format('%I', tablename), ', ')
          FROM pg_tables WHERE schemaname = 'public'
        );
      END $$;
    `);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await database?.close();
  });

  return { prisma, ...testRows(prisma) };
}

/**
 * A migrated database. Migrating takes seconds and loading a copy a fraction of
 * one, so the copy is kept until the migrations or PGlite change.
 */
async function loadMigrated() {
  const migrations = readMigrations();
  const { version } = JSON.parse(
    readFileSync(
      join(root, "node_modules/@electric-sql/pglite/package.json"),
      "utf8",
    ),
  );
  const hash = createHash("sha256")
    .update(JSON.stringify([version, migrations]))
    .digest("hex");
  const directory = join(root, "node_modules/.cache/jp-pglite");
  const path = join(directory, `${hash.slice(0, 16)}.tar`);

  const copy = await readFile(path).catch(() => null);
  if (copy) return new PGlite({ loadDataDir: new Blob([copy]) });

  const database = new PGlite();
  for (const migration of migrations) await database.exec(migration);
  const dump = await database.dumpDataDir("none");
  mkdirSync(directory, { recursive: true });
  // Renamed once it's complete, because other test files may be reading it.
  const partial = `${path}.${randomUUID()}`;
  await writeFile(partial, Buffer.from(await dump.arrayBuffer()));
  await rename(partial, path);
  return database;
}

function readMigrations() {
  const directory = join(root, "prisma/migrations");
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort()
    .map((name) => readFileSync(join(directory, name, "migration.sql"), "utf8"));
}
