import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The unit tests of every workspace. The browser tests in packages/e2e run
// with Playwright instead.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "trpc-server",
          root: "apps/trpc-server",
          include: ["src/**/*.test.ts"],
          // These need a MongoDB: see vitest.mongo.config.mts.
          exclude: ["**/*.mongo.test.ts"],
          setupFiles: ["common/prisma/mock.ts"],
          // Prisma reads the root .env by itself. If a test ever got the real
          // client, this keeps it away from the database named there.
          env: { MONGO_URI: "mongodb://unit-tests.invalid/none" },
        },
      },
      {
        // The web app imports by paths from "src/", as its tsconfig allows.
        resolve: {
          alias: {
            src: fileURLToPath(new URL("apps/web/src", import.meta.url)),
          },
        },
        test: {
          name: "web",
          root: "apps/web",
          include: ["src/**/*.test.ts"],
          // Loaded by Vitest and not by Node, so that vi.resetModules() also
          // makes RxDB start anew, as on a page that was just loaded.
          server: { deps: { inline: [/[\\/]rxdb[\\/]/] } },
        },
      },
      { test: { name: "mailer", root: "apps/mailer" } },
      { test: { name: "env", root: "packages/env" } },
    ],
  },
});
