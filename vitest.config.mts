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
          // These need a real Postgres: see vitest.postgres.config.mts.
          exclude: ["**/*.postgres.test.ts"],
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
      { test: { name: "common", root: "packages/common" } },
      { test: { name: "env", root: "packages/env" } },
    ],
  },
});
