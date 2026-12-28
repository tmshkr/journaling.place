import { defineConfig } from "vitest/config";

// The tests that need a real MongoDB, which `pnpm run test:mongo` starts. They
// are apart from vitest.config.mts because `pnpm run test` also runs where
// there is none, such as in the Docker image build.
export default defineConfig({
  test: {
    name: "mongo",
    root: "apps/trpc-server",
    include: ["src/**/*.mongo.test.ts"],
    // Prisma reads the root .env by itself. This keeps a client that isn't
    // given the test database away from the database named there.
    env: { MONGO_URI: "mongodb://unit-tests.invalid/none" },
  },
});
