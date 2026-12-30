import { defineConfig } from "vitest/config";

// The tests that need a real Postgres, which `pnpm run test:postgres` starts.
// They are apart from vitest.config.mts because `pnpm run test` also runs where
// there is none, such as in the Docker image build.
export default defineConfig({
  test: {
    name: "postgres",
    include: ["{apps,packages,scripts}/**/*.postgres.test.ts"],
    globalSetup: ["apps/trpc-server/src/postgresTemplate.ts"],
  },
});
