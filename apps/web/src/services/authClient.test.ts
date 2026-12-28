import { describe, expect, it, vi } from "vitest";
import { refreshSession } from "./authClient";

const session = vi.hoisted(() => ({
  error: null as Error | null,
  /** The error that the next reload ends with. */
  nextError: null as Error | null,
}));

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    $store: {
      atoms: {
        session: {
          // As Better Auth does, resolves whether or not the reload failed.
          get: () => ({
            error: session.error,
            isRefetching: false,
            refetch: async () => void (session.error = session.nextError),
          }),
        },
      },
    },
  }),
}));
vi.mock("better-auth/client/plugins", () => ({ magicLinkClient: () => ({}) }));

describe("refreshSession", () => {
  it("says whether the session was reloaded", async () => {
    session.nextError = new Error("Failed to fetch");
    await expect(refreshSession()).resolves.toBe(false);

    session.nextError = null;
    await expect(refreshSession()).resolves.toBe(true);
  });
});
