import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { env } from "@repo/env";
import { Client } from "pg";

/** A migrated database, which each test file gets a copy of. */
export const TEMPLATE = "jp_test_template";

/** The address of a database on the tests' server. */
export function testDatabaseUrl(name: string): string {
  const url = new URL(env.TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  return url.href;
}

/** Runs one statement on the tests' server, such as one that makes a database. */
export async function runOnServer(statement: string) {
  const client = new Client({ connectionString: env.TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}

/** Vitest's global setup: makes the template as a deployment does. */
export default async function setup() {
  await runOnServer(`CREATE DATABASE ${TEMPLATE}`);
  const command = "pnpm exec prisma migrate deploy".split(" ");
  await promisify(execFile)(
    "env",
    [`DATABASE_URL=${testDatabaseUrl(TEMPLATE)}`, ...command],
    { cwd: fileURLToPath(new URL("../../../", import.meta.url)) },
  );
}
