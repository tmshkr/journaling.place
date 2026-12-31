import { randomUUID } from "node:crypto";
import { createPrismaClient } from "common/prisma/client.ts";
import type { PrismaClient, User } from "common/prisma/generated/client.ts";
import { testRows } from "common/prisma/testRows.ts";
import { afterAll, beforeAll } from "vitest";
import { runOnServer, TEMPLATE, testDatabaseUrl } from "./postgresTemplate.ts";
import { createTestClient } from "./testClient.ts";

/**
 * A new database for one test file on a real Postgres, dropped after its tests.
 * For tests only.
 */
export function createPostgresTest() {
  const name = `jp_test_${randomUUID().slice(0, 8)}`;
  const url = testDatabaseUrl(name);
  const prisma = createPrismaClient({ url });

  beforeAll(() => runOnServer(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`));
  afterAll(async () => {
    await prisma.$disconnect();
    // By force, because a failed test can leave a connection open.
    await runOnServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });

  return {
    prisma,
    url,
    ...testRows(prisma),

    /**
     * Calls the procedures as `user`, connected with their current salt.
     * `afterAuthorize` runs once a call is authorized, before its handler.
     */
    createClient(
      user: Pick<User, "id" | "salt">,
      afterAuthorize?: () => Promise<unknown>,
    ) {
      let authorizing = !!afterAuthorize;
      // Authorizing is the first thing that finds the user.
      const interrupted = prisma.$extends({
        query: {
          user: {
            async findUnique({ args, query }) {
              const found = await query(args);
              if (authorizing) {
                authorizing = false;
                await afterAuthorize!();
              }
              return found;
            },
          },
        },
      }) as unknown as PrismaClient;
      return createTestClient(
        { userId: user.id, salt: user.salt },
        { prisma: afterAuthorize ? interrupted : prisma },
      );
    },
  };
}
