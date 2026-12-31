import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  askForSession,
  getAccountUser,
  getOtherUser,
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
  /** Asks the server, without changing what this tab believes. */
  ask: vi.fn(),
}));

/** The user with typed text that isn't stored. */
const unsaved = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("src/services/unsaved", () => ({
  hasUnsavedOf: (userId: string) => unsaved.userId === userId,
  onUnsavedChange: () => () => {},
}));
// The hook is called without a component here.
vi.mock("react", () => ({
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
}));
vi.mock("better-auth/react", () => ({
  createAuthClient: () => ({
    useSession: () => session,
    getSession: session.ask,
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

it("asks the server for the session, which can be newer than this tab's", async () => {
  const data = { session: { id: "new" }, user: { id: "someone" } };
  session.ask.mockResolvedValueOnce({ data });
  await expect(askForSession({ timeout: 20 })).resolves.toEqual({
    id: "new",
    userId: "someone",
  });
  expect(session.ask).toHaveBeenCalledWith({ fetchOptions: { timeout: 20 } });
  session.ask.mockResolvedValueOnce({ data: null, error: null });
  await expect(askForSession({ timeout: 20 })).resolves.toBeNull();

  session.ask.mockResolvedValueOnce({ data: null, error: { status: 0 } });
  await expect(askForSession({ timeout: 20 })).rejects.toThrow();
  session.ask.mockRejectedValueOnce(new Error("Failed to fetch"));
  await expect(askForSession({ timeout: 20 })).rejects.toThrow();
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

  it("stays with the user whose text isn't saved, though another one signs in", () => {
    const [me, another] = [{ id: "writer" }, { id: "next" }];
    session.data = { user: me };
    useSession();
    expect(getOtherUser()).toBeNull();
    unsaved.userId = "writer";
    session.data = { user: another };
    expect(useSession()).toEqual({ user: me, status: "replaced" });
    expect(getAccountUser()).toEqual(me);
    // Nothing may use the other one's session.
    expect(getSessionUser()).toBeNull();
    expect(getOtherUser()).toEqual(another);

    // They have signed in again.
    session.data = { user: me };
    expect(useSession()).toEqual({ user: me, status: "authenticated" });

    session.data = { user: another };
    unsaved.userId = null;
    expect(useSession()).toEqual({ user: another, status: "authenticated" });
    expect(getSessionUser()).toEqual(another);
    expect(getOtherUser()).toBeNull();
  });
});
