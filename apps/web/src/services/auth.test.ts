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
    isConnected: true,
    /** What an earlier page left in localStorage. */
    needsCleanup: false,
    dispatch: vi.fn(),
    cryptoStore: { clear: step("clear keys") },
    journalStore: { clear: step("clear old cache") },
    closeJournal: step("close"),
    signOut: step<{ error: unknown }>("sign out", { error: null }),
    refreshSession: step("refresh", true),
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
    noteLogout: vi.fn(() => void done.push("note logout")),
    noteCleanedUp: vi.fn(() => void done.push("note cleaned up")),
  };
});
vi.mock("src/services/localForage", () => mocks);
vi.mock("src/services/unsaved", () => mocks);
vi.mock("src/services/crypto", () => mocks);
vi.mock("src/services/logoutTabs", () => mocks);
vi.mock("src/services/logoutMarker", () => ({
  noteLogout: mocks.noteLogout,
  noteCleanedUp: mocks.noteCleanedUp,
  needsCleanup: () => mocks.needsCleanup,
}));
vi.mock("src/services/authClient", () => ({
  authClient: { signOut: mocks.signOut },
  getAccountUser: () => ({ id: "me" }),
  getSessionUser: () => mocks.session.user,
  refreshSession: mocks.refreshSession,
}));
vi.mock("src/services/rpc", () => ({
  onConnectionChange(listener: (connected: boolean) => void) {
    listener(mocks.isConnected);
    return () => {};
  },
}));
vi.mock("src/services/sync/account", () => mocks);
vi.mock("src/services/sync/database", () => mocks);
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));

const actions = (type: string) =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter((action) => action.type === `logout/${type}`);
const warning = () => actions("warnBeforeLogout").pop()?.payload;
const failure = () => actions("logoutFailed").pop()?.payload;
const isWarningOpen = () =>
  mocks.dispatch.mock.calls.some(
    ([{ payload }]) => payload?.name === "LogoutWarning" && payload.isVisible
  );

function expectNothingChanged() {
  expect(mocks.done).not.toContain("note logout");
  expect(mocks.done).not.toContain("close");
  expect(mocks.done).not.toContain("close other tabs");
  expect(mocks.done).not.toContain("clear keys");
  expect(mocks.done).not.toContain("remove database");
  expect(mocks.forgetUnsaved).not.toHaveBeenCalled();
  expect(window.location.assign).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.done.length = 0;
  mocks.session.user = { id: "me" };
  mocks.isConnected = true;
  mocks.needsCleanup = false;
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("window", { location: { assign: vi.fn() } });
  vi.stubGlobal("navigator", { onLine: true });
});

describe("logout", () => {
  it("logs out and removes the database when everything has synced", async () => {
    await logout();
    expect(isWarningOpen()).toBe(false);
    expect(mocks.removeDatabase).toHaveBeenCalledWith("me");
    expect(window.location.assign).toHaveBeenCalledWith("/");

    // The server first, or a failure would leave the user signed in without
    // their entries. Every tab has to have closed the database before it's
    // removed.
    const unordered = ["save in other tabs", "count waiting", "close"];
    expect(mocks.done.filter((step) => !unordered.includes(step))).toEqual([
      "save",
      "count",
      "sign out",
      "note logout",
      "close other tabs",
      "clear keys",
      "clear old cache",
      "note cleaned up",
      // Once more, because something may have been typed since.
      "count",
      "remove database",
    ]);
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
    expect(warning()).toEqual({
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
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
    expect(mocks.journalStore.clear).toHaveBeenCalled();
    expect(mocks.forgetUnsaved).toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
    expect(window.location.assign).toHaveBeenCalledWith("/");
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
      () => mocks.signOut.mockResolvedValueOnce({ error: { status: 500 } }),
    ],
    [
      "can't be reached",
      () => mocks.signOut.mockRejectedValueOnce(new Error("Failed to fetch")),
    ],
  ])("keeps everything if the server %s", async (_, fail) => {
    fail();
    await logout();
    expect(failure()).toBe("server");
    expectNothingChanged();

    // The user can try again.
    await logout();
    expect(window.location.assign).toHaveBeenCalledWith("/");
  });

  it("goes on if only the server's answer was lost", async () => {
    mocks.signOut.mockRejectedValueOnce(new Error("Failed to fetch"));
    mocks.refreshSession.mockImplementationOnce(async () => {
      mocks.session.user = null;
      return true;
    });
    await logout();
    expect(failure()).toBeUndefined();
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
  });

  it("removes the keys even if the account can't be closed, and keeps the entries", async () => {
    mocks.closeJournal.mockRejectedValueOnce(new Error("Loading chunk failed"));
    await logout();
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
    expect(window.location.assign).toHaveBeenCalledWith("/");
  });

  it("has the next page remove the keys if that fails", async () => {
    mocks.cryptoStore.clear.mockRejectedValueOnce(new Error("blocked"));
    await logout();
    expect(mocks.noteCleanedUp).not.toHaveBeenCalled();
    expect(window.location.assign).toHaveBeenCalledWith("/");
  });

  it("keeps the database if a tab may still use it, or saved something at last", async () => {
    mocks.closeOtherTabs.mockResolvedValueOnce(false);
    await logout();
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 0, setAside: 0 });
    mocks.countUnsynced.mockResolvedValueOnce({ edits: 1, setAside: 0 });
    await logout();
    expect(window.location.assign).toHaveBeenCalledTimes(2);
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
  });

  it("does it once when it's clicked twice", async () => {
    await Promise.all([logout(), logout()]);
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });
});

describe("finishLogout", () => {
  it("removes the keys that a logout which was interrupted left", async () => {
    await finishLogout();
    expect(mocks.done).toEqual([]);

    mocks.needsCleanup = true;
    // Or the entries could never be opened.
    mocks.cryptoStore.clear.mockRejectedValueOnce(new Error("blocked"));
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
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
    expect(mocks.journalStore.clear).toHaveBeenCalled();
    expect(mocks.removeDatabase).toHaveBeenCalledWith("me");
  });

  it("can keep the entries, for those that aren't synced", async () => {
    await clearLocalData({ keepEntries: true });
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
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
