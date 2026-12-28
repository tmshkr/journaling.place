import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAccountUser,
  getSessionUser,
  refreshSession,
  useSession,
} from "./authClient";

const session = vi.hoisted(() => ({
  data: null as { user: { id: string } } | null,
  isPending: false,
  error: null as Error | null,
  /** The error that the next reload ends with. */
  nextError: null as Error | null,
  /** The server never answers. */
  hangs: false,
}));

vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    useSession: () => session,
    $store: {
      atoms: {
        session: {
          // As Better Auth does, resolves whether or not the reload failed.
          get: () => ({
            data: session.data,
            error: session.error,
            isRefetching: false,
            refetch: async () => {
              if (session.hangs) await new Promise(() => {});
              session.error = session.nextError;
            },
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

  it("gives up after a time if the server never answers", async () => {
    session.nextError = null;
    session.hangs = true;
    await expect(refreshSession({ timeout: 20 })).resolves.toBe(false);
    session.hangs = false;
    await expect(refreshSession({ timeout: 20 })).resolves.toBe(true);
  });
});

describe("useSession", () => {
  beforeEach(() => {
    session.data = null;
    session.isPending = false;
  });

  it("goes from loading to signed out or signed in", () => {
    session.isPending = true;
    expect(useSession()).toEqual({ user: null, status: "loading" });
    session.isPending = false;
    expect(useSession()).toEqual({ user: null, status: "unauthenticated" });
    session.data = { user: { id: "me" } };
    expect(useSession()).toEqual({
      user: { id: "me" },
      status: "authenticated",
    });
  });

  // An expired session isn't a logout, which reloads every tab.
  it("goes on with the user whose session has expired", () => {
    session.data = { user: { id: "me" } };
    useSession();
    session.data = null;
    expect(useSession()).toEqual({ user: { id: "me" }, status: "expired" });
    expect(getAccountUser()).toEqual({ id: "me" });
    expect(getSessionUser()).toBeNull();

    session.data = { user: { id: "another" } };
    expect(getAccountUser()).toEqual({ id: "another" });
    expect(useSession().status).toBe("authenticated");
  });
});
