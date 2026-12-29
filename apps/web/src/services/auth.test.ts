import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLocalData,
  finishLogout,
  hasUnsyncedEntries,
  logout,
} from "./auth";

const mocks = vi.hoisted(() => {
  /** What was done, in this order. */
  const done: string[] = [];
  const step = <Result>(name: string, result?: Result) =>
    vi.fn(async (..._args: any[]) => {
      done.push(name);
      return result as Result;
    });
  return {
    done,
    session: { user: { id: "me" } as { id: string } | null },
    /** Whose entries this tab has open. */
    accountUser: { id: "me" },
    isConnected: true,
    /** What an earlier page left in localStorage. */
    needsCleanup: false,
    loggedOutUserId: null as string | null,
    /** A sign-out whose end isn't known. */
    isPending: false,
    passwordChange: "none",
    /** Whose keys are on this device. */
    keysOwner: "me",
    /** What the browser fails to read from the key store. */
    unreadable: new Set<"password changes" | "keys' owner">(),
    dispatch: vi.fn(),
    removeAllKeys: step("clear keys"),
    /** Who is signed in, if this tab has text of the last account. */
    otherUser: null as { id: string } | null,
    journalStore: { clear: step("clear old cache") },
    closeJournal: step("close"),
    signOut: step<{ error: unknown }>("sign out", { error: null }),
    countUnsynced: step("count", { edits: 0, setAside: 0 }),
    countPendingEdits: step("count waiting", { waiting: 0, refused: [] }),
    removeDatabase: step("remove database"),
    saveTyped: step<string[]>("save", []),
    forgetUnsaved: vi.fn(),
    saveInOtherTabs: step("save in other tabs", {
      tabs: ["other"],
      unsavedIds: [] as string[],
      isComplete: true,
    }),
    closeOtherTabs: step("close other tabs", true),
    hasTextElsewhere: vi.fn(async (_userId?: string) => false),
    noteSessionFound: vi.fn(),
    runLogout: vi.fn(async (task: () => Promise<void>, _options?: object) => {
      await task();
      return true;
    }),
    settleSignOut: step("settle"),
    /** What the server says about the session after a sign-out that failed. */
    askAboutSignOut: vi.fn(async () => "signedIn"),
    /** The session that the server ends. This tab's can be an older one. */
    askForSession: vi.fn(
      async (): Promise<{ id: string; userId: string } | null> => ({
        id: "session",
        userId: "me",
      })
    ),
    /** Another tab has found out that the user is logged out. */
    isLoggedOut: vi.fn(() => false),
    /** Finds out who is signed in, as the server says. */
    refreshSession: vi.fn(async () => true),
    leavePage: vi.fn(() => void done.push("leave")),
    noteSignOut: vi.fn((_signOut) => void done.push("note sign-out")),
    forgetSignOut: vi.fn(() => void done.push("forget sign-out")),
    noteLogout: vi.fn(() => void done.push("note logout")),
    noteCleanedUp: vi.fn(() => void done.push("note cleaned up")),
  };
});
vi.mock("src/services/localForage", () => mocks);
vi.mock("src/services/unsaved", () => mocks);
vi.mock("src/services/crypto", () => mocks);
vi.mock("src/services/keyring", () => ({
  async getKeysOwner() {
    if (mocks.unreadable.has("keys' owner")) throw new Error("Lost");
    return mocks.keysOwner;
  },
  removeAllKeys: mocks.removeAllKeys,
}));
vi.mock("src/services/logoutTabs", () => mocks);
vi.mock("src/services/logoutMarker", () => ({
  noteLogout: mocks.noteLogout,
  isLoggedOut: mocks.isLoggedOut,
  noteSignOut: mocks.noteSignOut,
  forgetSignOut: mocks.forgetSignOut,
  pendingSignOut: () => (mocks.isPending ? { sessionId: "it", at: 0 } : null),
  noteCleanedUp: mocks.noteCleanedUp,
  needsCleanup: () => mocks.needsCleanup,
  loggedOutUserId: () => mocks.loggedOutUserId,
}));
vi.mock("src/services/authClient", () => ({
  authClient: { signOut: mocks.signOut },
  getAccountUser: () => mocks.accountUser,
  getOtherUser: () => mocks.otherUser,
  askForSession: mocks.askForSession,
  refreshSession: mocks.refreshSession,
  getSessionUser: () => mocks.session.user,
}));
vi.mock("src/services/passwordChangeRecords", () => ({
  async passwordChangeState() {
    if (mocks.unreadable.has("password changes")) throw new Error("Lost");
    return mocks.passwordChange;
  },
}));
vi.mock("src/services/rpc", () => ({
  onConnectionChange(listener: (connected: boolean) => void) {
    listener(mocks.isConnected);
    return () => {};
  },
}));
vi.mock("src/services/sync/account", () => mocks);
vi.mock("src/services/sync/database", () => mocks);
vi.mock("src/store", () => ({
  store: { dispatch: mocks.dispatch },
}));

const actions = (type: string) =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter((action) => action.type === `logout/${type}`);
const warning = () => actions("warnBeforeLogout").pop()?.payload;
const failure = () => actions("logoutFailed").pop()?.payload;
const isWarningOpen = () => actions("warnBeforeLogout").length > 0;

function expectNothingChanged() {
  expect(mocks.done).not.toContain("note logout");
  expect(mocks.done).not.toContain("close");
  expect(mocks.done).not.toContain("close other tabs");
  expect(mocks.done).not.toContain("clear keys");
  expect(mocks.done).not.toContain("remove database");
  expect(mocks.forgetUnsaved).not.toHaveBeenCalled();
  expect(mocks.leavePage).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.done.length = 0;
  mocks.session.user = { id: "me" };
  mocks.accountUser = { id: "me" };
  mocks.isConnected = true;
  mocks.needsCleanup = false;
  mocks.isPending = false;
  mocks.passwordChange = "none";
  mocks.unreadable.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("navigator", { onLine: true });
});

describe("logout", () => {
  it("logs out and removes the database when everything has synced", async () => {
    await logout();
    expect(isWarningOpen()).toBe(false);
    expect(mocks.removeDatabase).toHaveBeenCalledWith("me");
    expect(mocks.leavePage).toHaveBeenCalled();

    // The server first, or a failure would leave the user signed in without
    // their entries. Every tab has to have closed the database before it's
    // removed.
    const unordered = ["save in other tabs", "count waiting", "close"];
    expect(mocks.done.filter((step) => !unordered.includes(step))).toEqual([
      "save",
      "count",
      // Before the server, or closing the tab now would leave the keys.
      "note sign-out",
      "sign out",
      "note logout",
      "close other tabs",
      "clear keys",
      "clear old cache",
      "note cleaned up",
      // Once more, because something may have been typed since.
      "count",
      "remove database",
      "leave",
    ]);
    expect(mocks.noteSignOut).toHaveBeenCalledWith({
      sessionId: "session",
      userId: "me",
    });
  });

  it("opens the warning, and does nothing else, when edits haven't synced", async () => {
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 2, setAside: 1 });
    mocks.saveInOtherTabs.mockResolvedValueOnce({
      tabs: ["other"],
      unsavedIds: ["typed there"],
      isComplete: true,
    });
    await logout();

    expect(mocks.countUnsynced).toHaveBeenCalledWith(["typed there"]);
    expect(isWarningOpen()).toBe(true);
    expect(warning()).toMatchObject({
      edits: 2,
      setAside: 1,
      unsaved: 1,
      isCertain: true,
    });
    expect(mocks.signOut).not.toHaveBeenCalled();
    expectNothingChanged();
  });

  it("keeps the database and removes every key when the user logs out anyway", async () => {
    for (let count = 0; count < 3; count++) {
      mocks.countUnsynced.mockResolvedValueOnce({ edits: 2, setAside: 0 });
    }
    await logout();
    await logout({ force: true });

    expect(mocks.signOut).toHaveBeenCalledOnce();
    expect(mocks.closeJournal).toHaveBeenCalled();
    expect(mocks.closeOtherTabs).toHaveBeenCalledWith(["other"]);
    expect(mocks.removeAllKeys).toHaveBeenCalled();
    expect(mocks.journalStore.clear).toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
    expect(mocks.leavePage).toHaveBeenCalled();
  });

  it("warns again if more typed text would be lost than the user was told", async () => {
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    await logout();
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 2, setAside: 0 });
    mocks.saveTyped.mockResolvedValueOnce(["not stored"]);
    await logout({ force: true });
    expect(warning()).toMatchObject({ edits: 2, unsaved: 1 });
    expectNothingChanged();

    mocks.countUnsynced.mockResolvedValueOnce({ edits: 2, setAside: 0 });
    mocks.saveTyped.mockResolvedValueOnce(["not stored"]);
    await logout({ force: true });
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it("waits for edits that are on their way", async () => {
    mocks.countPendingEdits.mockResolvedValueOnce({ waiting: 1, refused: [] });
    await logout();
    expect(mocks.countPendingEdits).toHaveBeenCalledTimes(2);
    expect(mocks.done.indexOf("count")).toBeGreaterThan(
      mocks.done.lastIndexOf("count waiting")
    );
    expect(isWarningOpen()).toBe(false);
  });

  it("doesn't wait for them without end, or without a connection", async () => {
    vi.useFakeTimers();
    const { countPendingEdits } = mocks;
    const original = countPendingEdits.getMockImplementation()!;
    countPendingEdits.mockResolvedValue({ waiting: 1, refused: [] });
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    const loggingOut = logout();
    await vi.advanceTimersByTimeAsync(5000);
    await loggingOut;
    expect(isWarningOpen()).toBe(true);

    mocks.countPendingEdits.mockClear();
    mocks.isConnected = false;
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    await logout();
    expect(mocks.countPendingEdits).not.toHaveBeenCalled();
    countPendingEdits.mockImplementation(original);
    vi.useRealTimers();
  });

  it.each([
    [
      "the entries can't be counted",
      () => mocks.countUnsynced.mockRejectedValueOnce(new Error("broken")),
    ],
    [
      "another tab doesn't answer in time",
      () =>
        mocks.saveInOtherTabs.mockResolvedValueOnce({
          tabs: ["other"],
          unsavedIds: [],
          isComplete: false,
        }),
    ],
  ])("warns that it can't tell if %s", async (_, happen) => {
    happen();
    await logout();
    expect(isWarningOpen()).toBe(true);
    expect(warning()).toMatchObject({ isCertain: false });
    expectNothingChanged();
  });

  it("says that it needs a connection, and keeps everything", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    await logout({ force: true });
    expect(failure()).toBe("offline");
    expect(mocks.signOut).not.toHaveBeenCalled();
    expectNothingChanged();
  });

  it.each([
    [
      "answers with an error",
      () => mocks.signOut.mockResolvedValueOnce({ error: { status: 403 } }),
    ],
    [
      "can't be reached",
      () => mocks.signOut.mockRejectedValueOnce(new Error("Failed to fetch")),
    ],
  ])("keeps everything if the server %s", async (_, fail) => {
    fail();
    await logout();
    expect(failure()).toBe("signedIn");
    expectNothingChanged();

    // The user can try again.
    await logout();
    expect(mocks.leavePage).toHaveBeenCalled();
  });

  it("goes on if only the server's answer was lost", async () => {
    mocks.signOut.mockRejectedValueOnce(new Error("Failed to fetch"));
    mocks.askAboutSignOut.mockResolvedValueOnce("loggedOut");
    await logout();
    expect(failure()).toBeUndefined();
    expect(mocks.removeAllKeys).toHaveBeenCalled();
  });

  it("removes the keys even if the account can't be closed, and keeps the entries", async () => {
    mocks.closeJournal.mockRejectedValueOnce(new Error("Loading chunk failed"));
    await logout();
    expect(mocks.removeAllKeys).toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
    expect(mocks.leavePage).toHaveBeenCalled();
  });

  it("has the next page remove the keys if that fails", async () => {
    mocks.removeAllKeys.mockRejectedValueOnce(new Error("blocked"));
    await logout();
    expect(mocks.noteCleanedUp).not.toHaveBeenCalled();
    expect(mocks.leavePage).toHaveBeenCalled();
  });

  it("keeps the database if a tab may still use it, or saved something at last", async () => {
    mocks.closeOtherTabs.mockResolvedValueOnce(false);
    await logout();
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 0, setAside: 0 });
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    await logout();
    expect(mocks.leavePage).toHaveBeenCalledTimes(2);
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
  });

  it("does it once when it's clicked twice", async () => {
    await Promise.all([logout(), logout()]);
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });
});

describe("logout, while its end isn't known", () => {
  it("forgets the sign-out only if the server has refused it", async () => {
    mocks.signOut.mockResolvedValueOnce({ error: { status: 403 } });
    await logout();
    expect(mocks.forgetSignOut).toHaveBeenCalledOnce();

    // The server may still do it.
    mocks.forgetSignOut.mockClear();
    for (const [outcome, told] of [
      ["signedIn", "late"],
      ["unknown", "server"],
    ]) {
      mocks.isPending = true;
      mocks.signOut.mockResolvedValueOnce({ error: { status: 0 } });
      mocks.askAboutSignOut.mockResolvedValueOnce(outcome);
      await logout();
      expect(failure()).toBe(told);
    }
    // A proxy says so while the app behind it may go on.
    mocks.signOut.mockResolvedValueOnce({ error: { status: 502 } });
    await logout();
    expect(mocks.forgetSignOut).not.toHaveBeenCalled();
    expectNothingChanged();
  });
});

describe("logout, by what the server says afterwards", () => {
  const failWith = (outcome: string) => {
    mocks.signOut.mockResolvedValueOnce({ error: { status: 0 } });
    mocks.askAboutSignOut.mockResolvedValueOnce(outcome);
  };

  it("fails if anyone is signed in, also with another session", async () => {
    failWith("replaced");
    await logout();
    expect(failure()).toBe("signedIn");
    // It's about a session that is gone, and says nothing about this one.
    expect(mocks.forgetSignOut).toHaveBeenCalled();
    expectNothingChanged();
  });

  // runLogout() then closes this tab like any other. The keys may be those of
  // someone who has signed in since.
  it.each([
    ["the answer was lost", () => failWith("settled")],
    ["the answer came", () => mocks.isLoggedOut.mockReturnValueOnce(true)],
  ])("isn't a failure if another tab knew first and %s", async (_, set) => {
    set();
    await logout();
    expect(mocks.signOut).toHaveBeenCalledOnce();
    expect(failure()).toBeUndefined();
    expectNothingChanged();
  });

  it("notes the session that the server knows, not this tab's", async () => {
    mocks.askForSession.mockResolvedValueOnce({
      id: "a newer one",
      userId: "me",
    });
    await logout();
    expect(mocks.noteSessionFound).toHaveBeenCalled();
    expect(mocks.noteSignOut).toHaveBeenCalledWith({
      sessionId: "a newer one",
      userId: "me",
    });
  });

  it("doesn't take having no session for one", async () => {
    mocks.askForSession.mockResolvedValueOnce(null);
    await logout();
    expect(mocks.noteSessionFound).not.toHaveBeenCalled();
  });

  it("isn't sure if an earlier sign-out may still be carried out", async () => {
    mocks.isPending = true;
    mocks.askForSession.mockRejectedValueOnce(new Error("Failed to fetch"));
    await logout();
    expect(failure()).toBe("server");
  });

  it("doesn't ask for a sign-out if the server can't be reached before", async () => {
    mocks.askForSession.mockRejectedValueOnce(new Error("Failed to fetch"));
    await logout();
    expect(failure()).toBe("notAsked");
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.noteSignOut).not.toHaveBeenCalled();
    expectNothingChanged();
  });
});

describe("logout, in a tab that hasn't noticed another account's sign-in", () => {
  beforeEach(() => {
    mocks.askForSession.mockResolvedValueOnce({ id: "b", userId: "another" });
  });

  it("leaves that one's session alone, and learns of it", async () => {
    await logout({ force: true });
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.noteSignOut).not.toHaveBeenCalled();
    expect(mocks.refreshSession).toHaveBeenCalledOnce();
    expect(actions("stopLogout")).toHaveLength(1);
    expect(actions("askToDiscard")).toEqual([]);
    expect(failure()).toBeUndefined();
    expectNothingChanged();
  });

  it("leaves it alone too if it notices while it looks for unsynced text", async () => {
    mocks.saveTyped.mockImplementationOnce(async () => {
      mocks.accountUser = { id: "another" };
      return [];
    });
    await logout({ force: true });
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(mocks.refreshSession).toHaveBeenCalledOnce();
    expectNothingChanged();
  });

  it("asks about text that isn't stored, as it does once it has noticed", async () => {
    mocks.refreshSession.mockImplementationOnce(async () => {
      mocks.otherUser = { id: "another" };
      return true;
    });
    await logout({ force: true });
    mocks.otherUser = null;
    expect(actions("askToDiscard").pop()?.payload).toBe(true);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("says so if it can't find out more", async () => {
    mocks.refreshSession.mockResolvedValueOnce(false);
    await logout({ force: true });
    expect(mocks.signOut).not.toHaveBeenCalled();
    expect(failure()).toBe("notAsked");
  });
});

describe("logout, when another tab is silent", () => {
  const silent = { tabs: ["other"], unsavedIds: [], isComplete: false };

  it("says that its text may be lost, and warns again if that is new", async () => {
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    await logout();
    expect(warning()).toMatchObject({ isTabSilent: false });

    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    mocks.saveInOtherTabs.mockResolvedValueOnce(silent);
    await logout({ force: true });
    expect(warning()).toMatchObject({ isTabSilent: true });
    expectNothingChanged();

    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    mocks.saveInOtherTabs.mockResolvedValueOnce(silent);
    await logout({ force: true });
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it("keeps the database if a tab has got text since", async () => {
    mocks.hasTextElsewhere.mockResolvedValueOnce(true);
    await logout();
    expect(mocks.leavePage).toHaveBeenCalled();
    expect(mocks.hasTextElsewhere).toHaveBeenCalledWith("me");
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
  });
});

it("asks for the text of the account whose keys it removes", async () => {
  mocks.keysOwner = "the last account";
  await logout();
  expect(mocks.saveInOtherTabs).toHaveBeenCalledWith("the last account");
  mocks.keysOwner = "me";
});

describe("logout, while something else is under way", () => {
  it("says so if it can't start, instead of doing nothing", async () => {
    mocks.runLogout.mockResolvedValueOnce(false);
    await logout();
    expect(actions("startLogout")).toHaveLength(1);
    expect(failure()).toBe("busy");
    expect(mocks.runLogout.mock.calls[0][1]).toEqual({ timeout: 10_000 });
    expectNothingChanged();
  });

  it("asks about the text of the last account, and leaves the next one's session", async () => {
    mocks.otherUser = { id: "another" };
    await logout({ force: true });
    mocks.otherUser = null;
    expect(actions("askToDiscard").pop()?.payload).toBe(true);
    expect(mocks.runLogout).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
    expectNothingChanged();
  });
});

describe("logout, around a password change", () => {
  it("is refused while one is under way", async () => {
    mocks.passwordChange = "running";
    await logout({ force: true });
    expect(failure()).toBe("passwordChange");
    expect(mocks.signOut).not.toHaveBeenCalled();
    expectNothingChanged();
  });

  it("warns if one may still go through, though everything has synced", async () => {
    mocks.passwordChange = "unknown";
    await logout();
    expect(warning()).toMatchObject({ edits: 0, isPasswordUnknown: true });
    expectNothingChanged();
    await logout({ force: true });
    expect(mocks.leavePage).toHaveBeenCalled();
  });
});

describe("logout, when the browser's storage fails", () => {
  it.each(["password changes", "keys' owner"] as const)(
    "warns that it can't tell if the %s can't be read, and then logs out anyway",
    async (what) => {
      mocks.unreadable.add(what);
      await logout();
      expect(warning()).toMatchObject({ isCertain: false });
      expect(failure()).toBeUndefined();
      expect(mocks.signOut).not.toHaveBeenCalled();
      expectNothingChanged();

      // It still can't be read.
      await logout({ force: true });
      expect(mocks.signOut).toHaveBeenCalledOnce();
      expect(mocks.removeAllKeys).toHaveBeenCalled();
      expect(mocks.leavePage).toHaveBeenCalled();
    }
  );

  it("logs out anyway with nothing readable, and keeps the database", async () => {
    mocks.unreadable.add("password changes").add("keys' owner");
    const count = mocks.countUnsynced.getMockImplementation()!;
    mocks.countUnsynced.mockRejectedValue(new Error("Lost"));
    mocks.removeAllKeys.mockRejectedValueOnce(new Error("Lost"));
    await logout();
    await logout({ force: true });
    mocks.countUnsynced.mockImplementation(count);
    expect(mocks.signOut).toHaveBeenCalledOnce();
    // The next page removes the keys.
    expect(mocks.noteLogout).toHaveBeenCalled();
    expect(mocks.noteCleanedUp).not.toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
    expect(mocks.leavePage).toHaveBeenCalled();
  });

  it("warns again if only the second try can't read about password changes", async () => {
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    await logout();
    expect(warning()).toMatchObject({ isPasswordUnknown: false });
    mocks.unreadable.add("password changes");
    await logout({ force: true });
    expect(warning()).toMatchObject({ isPasswordUnknown: true });
    expectNothingChanged();
  });

  it("says that it failed after any other error, without its message", async () => {
    mocks.saveInOtherTabs.mockRejectedValueOnce(new TypeError("a secret"));
    await logout();
    expect(failure()).toBe("server");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "secret"
    );
    expectNothingChanged();

    // The user can try again.
    await logout();
    expect(mocks.leavePage).toHaveBeenCalled();
  });
});

describe("finishLogout", () => {
  it("first finds out how a sign-out ended", async () => {
    mocks.isPending = true;
    mocks.settleSignOut.mockImplementationOnce(async () => {
      mocks.needsCleanup = true;
      mocks.isPending = false;
    });
    await finishLogout();
    expect(mocks.removeAllKeys).toHaveBeenCalled();
    expect(mocks.leavePage).not.toHaveBeenCalled();
  });

  it("removes nothing if the user is still signed in", async () => {
    mocks.isPending = true;
    await finishLogout();
    expect(mocks.done).toEqual(["settle"]);
  });

  it("leaves a page whose user is logged out by then", async () => {
    mocks.isPending = true;
    mocks.session.user = null;
    mocks.settleSignOut.mockImplementationOnce(async () => {
      mocks.needsCleanup = true;
      mocks.isPending = false;
    });
    await finishLogout();
    expect(mocks.done).toEqual([
      "clear keys",
      "clear old cache",
      "note cleaned up",
      "leave",
    ]);
  });

  it("removes the keys that a logout which was interrupted left", async () => {
    await finishLogout();
    expect(mocks.done).toEqual([]);

    mocks.needsCleanup = true;
    // Or the entries could never be opened.
    mocks.removeAllKeys.mockRejectedValueOnce(new Error("blocked"));
    await finishLogout();
    expect(mocks.noteCleanedUp).not.toHaveBeenCalled();

    await finishLogout();
    expect(mocks.done).toEqual([
      "clear keys",
      "clear old cache",
      "note cleaned up",
    ]);
  });
});

describe("clearLocalData", () => {
  it("removes the keys and the entries", async () => {
    await clearLocalData();
    expect(mocks.closeJournal).toHaveBeenCalled();
    expect(mocks.removeAllKeys).toHaveBeenCalled();
    expect(mocks.journalStore.clear).toHaveBeenCalled();
    expect(mocks.removeDatabase).toHaveBeenCalledWith("me");
  });

  it("can keep the entries, for those that aren't synced", async () => {
    await clearLocalData({ keepEntries: true });
    expect(mocks.removeAllKeys).toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
  });
});

it("says whose keys it removes, because others have to be told of a password change", async () => {
  await logout();
  expect(mocks.removeAllKeys).toHaveBeenLastCalledWith({ userId: "me" });
  await clearLocalData();
  expect(mocks.removeAllKeys).toHaveBeenLastCalledWith({ userId: "me" });
  // A blocked account can log out while the keys are still the last one's.
  mocks.keysOwner = "the last account";
  mocks.needsCleanup = true;
  mocks.loggedOutUserId = "me";
  await finishLogout();
  expect(mocks.removeAllKeys).toHaveBeenLastCalledWith({ userId: "me" });
  // If the logout didn't note who it was, the keys are all there is to go by.
  mocks.loggedOutUserId = null;
  await finishLogout();
  mocks.keysOwner = "me";
  expect(mocks.removeAllKeys).toHaveBeenLastCalledWith({
    userId: "the last account",
  });
});

it("counts entries as unsynced if it can't tell", async () => {
  expect(await hasUnsyncedEntries()).toBe(false);
  mocks.countUnsynced.mockResolvedValueOnce({ edits: 2, setAside: 0 });
  expect(await hasUnsyncedEntries()).toBe(true);
  mocks.countUnsynced.mockResolvedValueOnce({ edits: 0, setAside: 1 });
  expect(await hasUnsyncedEntries()).toBe(true);
  mocks.countUnsynced.mockRejectedValueOnce(new Error("not open"));
  expect(await hasUnsyncedEntries()).toBe(true);
});
