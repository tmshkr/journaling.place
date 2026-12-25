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
          setupFiles: ["common/prisma/mock.ts"],
        },
      },
      { test: { name: "web", root: "apps/web", include: ["src/**/*.test.ts"] } },
      { test: { name: "mailer", root: "packages/mailer" } },
    ],
  },
});
