import { defineConfig } from "vitest/config";

// The tests of scripts/migrate-to-postgres, for which `pnpm run test:migration`
// starts a MongoDB and a Postgres.
export default defineConfig({
  test: {
    name: "migration",
    include: ["scripts/migrate-to-postgres/*.test.ts"],
    globalSetup: ["apps/trpc-server/src/postgresTemplate.ts"],
    testTimeout: 30_000,
  },
});
