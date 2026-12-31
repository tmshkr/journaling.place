// What a logout does in the other tabs, each with its own memory. They share
// the BroadcastChannel and localStorage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks } from "./fakeLocks";

interface TabOptions {
  /** Whose entries are open. */
  userId?: string;
  /** Text that can't be stored. */
  unsavedIds?: string[];
  /** Never finishes saving, or closing. */
  hangs?: boolean;
  /** Is frozen or too busy: it doesn't even hear the other tabs. */
  isSilent?: boolean;
}

const stored = new Map<string, string>();
/** What the tabs share as the current key's salt. */
let storedSalt: string | null;
const channels: BroadcastChannel[] = [];
let locks: FakeLocks;
/** The server's session, which a tab only sees by asking. */
let server: {
  sessionId: string | null;
  isReachable: boolean;
  /** Called while a tab waits for the answer. */
  onAsked?: () => void;
};

let areNewTabsSilent = false;

/** Opens a tab, which has nothing in memory yet. */
async function openTab({
  userId = "me",
  unsavedIds = [],
  hangs = false,
  isSilent = false,
}: TabOptions = {}) {
  const done: string[] = [];
  /** What the user was told or stopped from, one after another. */
  const told: string[] = [];
  let { sessionId } = server;
  let refreshes = 0;
  areNewTabsSilent = isSilent;
  const step = async (name: string) => {
    done.push(name);
    if (hangs) await new Promise(() => {});
  };
  const window = Object.assign(new EventTarget(), {
    location: {
      replace: () => void done.push("leave"),
      reload: () => void done.push("reload"),
    },
  });
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible",
  });
  vi.resetModules();
  vi.doMock("src/services/unsaved", () => ({
    saveTyped: () => step("save").then(() => unsavedIds),
    forgetUnsaved: () => void done.push("forget unsaved"),
  }));
  vi.doMock("src/services/crypto", () => ({
    closeJournal: () => step("close"),
  }));
  vi.doMock("src/services/keyring", () => ({
    getStoredSalt: async () => storedSalt,
  }));
  vi.doMock("src/services/sync/ready", () => ({
    setNotReady: () => void done.push("stop writing"),
  }));
  vi.doMock("src/services/authClient", () => ({
    getAccountUser: () => ({ id: userId }),
    getSessionUser: () => (sessionId ? { id: userId } : null),
    getSessionId: () => sessionId,
    async refreshSession() {
      refreshes++;
      server.onAsked?.();
      if (server.isReachable) sessionId = server.sessionId;
      return server.isReachable;
    },
  }));
  vi.doMock("src/store", () => ({
    store: {
      dispatch({ type, payload }) {
        if (type === "logout/hidePages") done.push("hide");
        if (type === "logout/logoutFailed") told.push(`failed: ${payload}`);
        if (type === "logout/noteStillSignedIn") told.push("still signed in");
        if (type === "logout/setRunningElsewhere") {
          told.push(payload ? "read-only" : "writable");
        }
        if (type === "network/setWaitingForServer") {
          told.push(payload ? "waiting" : "not waiting");
        }
      },
    },
  }));
  const tabs = await import("./logoutTabs");
  const marker = await import("./logoutMarker");
  const { thisTab, unsavedLockName } = await import("./locks");
  const inTab = <Result>(run: () => Result) => {
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", document);
    return run();
  };
  inTab(() => tabs.watchLogouts());
  return {
    ...tabs,
    ...marker,
    done,
    told,
    countRefreshes: () => refreshes,
    /** Has typed something that isn't stored yet. */
    holdUnsavedLock: () =>
      locks.request(
        unsavedLockName({ userId: "me", tab: thisTab }),
        () => new Promise(() => {})
      ),
    settleSignOut: () => inTab(tabs.settleSignOut),
    runLogout: (task: () => Promise<void>, options = {}) =>
      inTab(() => tabs.runLogout(task, options)),
    /** Knows the server's session, as after a reload of it. */
    learnSession: () => void (sessionId = server.sessionId),
    checkForLogout: () => inTab(tabs.checkForLogout),
    fire(type: string, fields = {}) {
      const target = type === "resume" ? document : window;
      const event = Object.assign(new Event(type), fields);
      inTab(() => target.dispatchEvent(event));
    },
  };
}

/** Waits for something that only ends when its time is up. */
async function skipTime<Result>(start: () => Promise<Result>) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let isDone = false;
  const result = start().finally(() => (isDone = true));
  while (!isDone) {
    // The tabs' messages take real time.
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(10);
  }
  vi.useRealTimers();
  return result;
}

beforeEach(() => {
  stored.clear();
  storedSalt = "salt";
  locks = new FakeLocks();
  server = { sessionId: "session", isReachable: true };
  areNewTabsSilent = false;
  vi.stubGlobal("navigator", { locks });
  vi.stubGlobal("localStorage", {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => void stored.set(name, value),
    removeItem: (name: string) => void stored.delete(name),
  });
  const { BroadcastChannel } = globalThis;
  vi.stubGlobal(
    "BroadcastChannel",
    class extends BroadcastChannel {
      constructor(name: string) {
        super(name);
        channels.push(this);
        if (areNewTabsSilent) {
          Object.defineProperty(this, "onmessage", { set() {} });
        }
      }
    }
  );
});
afterEach(() => {
  channels.splice(0).forEach((channel) => channel.close());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("has the other tabs save what is typed, and tells what they couldn't", async () => {
  const tab = await openTab();
  const others = [
    await openTab({ unsavedIds: ["one"] }),
    await openTab({ unsavedIds: ["two"] }),
  ];
  const result = await tab.saveInOtherTabs("me");
  expect(result.unsavedIds.sort()).toEqual(["one", "two"]);
  expect(result.tabs).toHaveLength(2);
  expect(result.isComplete).toBe(true);
  expect(tab.done).toEqual([]);
  for (const other of others) expect(other.done).toEqual(["save"]);
});

it("says so if a tab doesn't finish saving", async () => {
  const tab = await openTab();
  await openTab({ hangs: true });
  const result = await skipTime(() => tab.saveInOtherTabs("me"));
  expect(result.isComplete).toBe(false);
});

it("waits until the other tabs have closed the entries, which then reload", async () => {
  const tab = await openTab();
  const other = await openTab();
  const { tabs } = await tab.saveInOtherTabs("me");
  tab.noteLogout();
  expect(await tab.closeOtherTabs(tabs)).toBe(true);
  await vi.waitFor(() =>
    expect(other.done).toEqual([
      "save",
      "hide",
      "save",
      "close",
      "forget unsaved",
      "leave",
    ])
  );
});

it("closes only the tabs of the last account when another one signs in", async () => {
  const tab = await openTab({ userId: "b" });
  const another = await openTab({ userId: "b" });
  const last = await openTab({ userId: "a" });
  const { tabs } = await tab.saveInOtherTabs("a");
  expect(tabs).toHaveLength(2);
  expect(await tab.closeOtherTabs(tabs, { exceptUserId: "b" })).toBe(true);
  await vi.waitFor(() => expect(last.done).toContain("leave"));
  expect(last.done).toContain("close");
  expect(another.done).toEqual(["save"]);
});

it("says so if a tab doesn't close them", async () => {
  const tab = await openTab();
  await openTab({ hangs: true });
  const { tabs } = await skipTime(() => tab.saveInOtherTabs("me"));
  expect(tabs).toHaveLength(1);
  tab.noteLogout();
  expect(await skipTime(() => tab.closeOtherTabs(tabs))).toBe(false);
});

it.each(["storage", "pageshow", "resume"])(
  "closes a tab that missed the message, on %s, without saving anything",
  async (event) => {
    const tab = await openTab();
    const other = await openTab();
    other.fire(event);
    expect(other.done).toEqual([]);

    // It was frozen when the user logged out a minute ago.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 60_000 });
    tab.noteLogout();
    vi.useRealTimers();
    other.fire(event);
    // At once, so that nothing is seen, or saved by an editor that closes.
    const atOnce = ["stop writing", "forget unsaved", "hide"];
    expect(other.done.slice(0, 3)).toEqual(atOnce);
    await vi.waitFor(() => expect(other.done).toContain("leave"));
    expect(other.done).not.toContain("save");
    expect(other.done).toContain("close");
  }
);

it("reloads even if closing the entries fails or takes too long", async () => {
  const tab = await openTab();
  const other = await openTab({ hangs: true });
  tab.noteLogout();
  vi.useFakeTimers();
  other.fire("storage");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(other.done).toContain("leave");
});

it("doesn't close a tab that was opened after the logout", async () => {
  const tab = await openTab();
  tab.noteLogout();
  const later = await openTab();
  later.fire("pageshow");
  expect(later.done).toEqual([]);
  expect(later.isLoggedOut()).toBe(false);
  expect(tab.needsCleanup()).toBe(true);
  tab.noteCleanedUp();
  expect(later.needsCleanup()).toBe(false);
});

it("tells an expired session from a logout, also in an older version", async () => {
  const tab = await openTab();
  await tab.checkForLogout();
  expect(tab.done).toEqual([]);

  storedSalt = null;
  await tab.checkForLogout();
  await vi.waitFor(() => expect(tab.done).toContain("leave"));
});

it("closes a tab whose session has ended before the keys are removed", async () => {
  const tab = await openTab();
  const other = await openTab();
  tab.noteLogout();
  await other.checkForLogout();
  await vi.waitFor(() => expect(other.done).toContain("leave"));
});

it("leaves the tab in which the user logs out alone", async () => {
  const tab = await openTab();
  await tab.runLogout(async () => {
    tab.noteLogout();
    await tab.closeOtherTabs([]);
    tab.fire("pageshow");
    await tab.checkForLogout();
    expect(tab.done).toEqual([]);
    tab.leavePage();
  });
  expect(tab.done).toEqual(["forget unsaved", "leave"]);
});

it("isn't closed after a logout that failed, if a session was found meanwhile", async () => {
  server.sessionId = null;
  const tab = await openTab();
  storedSalt = null;
  await tab.runLogout(async () => {
    await tab.checkForLogout();
    // The user has signed in again in another tab. The next answer can't be
    // read, so this tab goes on knowing of none.
    tab.noteSessionFound();
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(tab.done).toEqual([]);

  await tab.runLogout(() => tab.checkForLogout());
  await vi.waitFor(() => expect(tab.done).toContain("leave"));
});

describe("a tab that doesn't answer", () => {
  it("counts if it has text that isn't stored", async () => {
    const tab = await openTab();
    const silent = await openTab({ isSilent: true });
    void silent.holdUnsavedLock();
    const result = await skipTime(() => tab.saveInOtherTabs("me"));
    expect(result.isComplete).toBe(false);
    expect(await tab.hasTextElsewhere("me")).toBe(true);
    // So the database isn't removed.
    tab.noteLogout();
    expect(await skipTime(() => tab.closeOtherTabs(result.tabs))).toBe(false);
  });

  it("doesn't if it has none, or another account's", async () => {
    const tab = await openTab();
    const silent = await openTab({ isSilent: true });
    void silent.holdUnsavedLock();
    const result = await tab.saveInOtherTabs("someone else");
    expect(result).toEqual({ tabs: [], unsavedIds: [], isComplete: true });
    expect(await tab.hasTextElsewhere("someone else")).toBe(false);
  });

  it("isn't waited for if it types while the others are asked", async () => {
    const tab = await openTab();
    const silent = await openTab({ isSilent: true });
    const asking = tab.saveInOtherTabs("me");
    void silent.holdUnsavedLock();
    expect((await asking).isComplete).toBe(false);
  });

  it("counts if it's known at all, in a browser without locks", async () => {
    vi.stubGlobal("navigator", {});
    const other = await openTab();
    const tab = await openTab();
    // They have said hello.
    await vi.waitFor(() => expect(tab.knownTabs.size).toBe(1));
    channels[0].onmessage = null;
    const result = await skipTime(() => tab.saveInOtherTabs("me"));
    expect(result.isComplete).toBe(false);

    // It says so when it's closed.
    other.fire("pagehide");
    await vi.waitFor(() => expect(tab.knownTabs.size).toBe(0));
    expect((await tab.saveInOtherTabs("me")).isComplete).toBe(true);
  });
});

describe("while the user logs out in another tab", () => {
  it("nothing can be typed, until that ends without a logout", async () => {
    const tab = await openTab();
    const other = await openTab();
    await tab.runLogout(async () => {
      await tab.saveInOtherTabs("me");
      expect(other.told).toEqual(["read-only"]);
    });
    await vi.waitFor(() =>
      expect(other.told).toEqual(["read-only", "writable"])
    );
  });

  it("nothing can be typed until that tab is gone, if it crashes", async () => {
    const other = await openTab();
    let crash = () => {};
    void locks.request("logout", () => new Promise<void>((end) => (crash = end)));
    const [channel] = channels;
    const save = { type: "save", request: "from a tab that crashes" };
    channel.onmessage!({ data: save } as MessageEvent);
    await vi.waitFor(() => expect(other.done).toContain("save"));
    expect(other.told).toEqual(["read-only"]);
    crash();
    await vi.waitFor(() =>
      expect(other.told).toEqual(["read-only", "writable"])
    );
  });

  it("another logout doesn't start", async () => {
    const [tab, other] = [await openTab(), await openTab()];
    const task = vi.fn(async () => {});
    let hasRun: boolean | null = null;
    await tab.runLogout(async () => {
      hasRun = await skipTime(() => other.runLogout(task));
    });
    expect(hasRun).toBe(false);
    expect(task).not.toHaveBeenCalled();
    await expect(other.runLogout(task)).resolves.toBe(true);
    expect(task).toHaveBeenCalledOnce();
  });

  it("another logout can wait for that, unless it has closed its tab", async () => {
    const [tab, other] = [await openTab(), await openTab()];
    const task = vi.fn(async () => {});
    let waiting: Promise<boolean> | null = null;
    const start = async () => {
      waiting = other.runLogout(task, { timeout: 5000 });
      await new Promise((resolve) => setTimeout(resolve, 1200));
    };
    await tab.runLogout(start);
    await expect(waiting).resolves.toBe(true);
    expect(task).toHaveBeenCalledOnce();

    await tab.runLogout(async () => {
      await start();
      tab.noteLogout();
    });
    await expect(waiting).resolves.toBe(true);
    expect(task).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(other.done).toContain("leave"));
  });
});

it("looks for a session when another tab opens, if it has none", async () => {
  const signedIn = await openTab();
  server.sessionId = null;
  const expired = await openTab();
  server.sessionId = "a new session";
  // The user has signed in again there. This tab may be the one that syncs.
  await openTab();
  await vi.waitFor(() => expect(expired.countRefreshes()).toBe(1));
  expect(signedIn.countRefreshes()).toBe(0);
});

describe("a sign-out whose end isn't known", () => {
  it("is a logout once the session is gone, in every tab", async () => {
    const tab = await openTab();
    const other = await openTab();
    // The tab is closed before the answer. The server has done it.
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.sessionId = null;
    other.fire("storage");
    await vi.waitFor(() => expect(other.done).toContain("leave"));
    expect(other.done).toContain("save");
    expect(other.needsCleanup()).toBe(true);
    // Whoever finishes it may be another account's page.
    expect(other.loggedOutUserId()).toBe("me");
    other.noteCleanedUp();
    expect(other.loggedOutUserId()).toBeNull();
    expect(other.pendingSignOut()).toBeNull();
  });

  it("is one too if someone has signed in since", async () => {
    const tab = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.sessionId = "a new session";
    const later = await openTab();
    await later.settleSignOut();
    expect(later.needsCleanup()).toBe(true);
    // This page goes on, and removes the keys itself.
    expect(later.isLoggedOut()).toBe(false);
    expect(later.done).toEqual([]);
  });

  it("isn't one while the user is still signed in", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const tab = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    const later = await openTab();
    await later.settleSignOut();
    expect(later.needsCleanup()).toBe(false);
    // The server may still get the request, so it's asked once more.
    expect(later.pendingSignOut()).not.toBeNull();

    vi.setSystemTime(Date.now() + 40_000);
    const muchLater = await openTab();
    await muchLater.settleSignOut();
    expect(muchLater.pendingSignOut()).toBeNull();
    expect(muchLater.needsCleanup()).toBe(false);
    expect(muchLater.done).toEqual([]);
  });

  it("is said not to have happened once it can't any more", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const tab = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    tab.fire("storage");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tab.told).toEqual([]);

    vi.setSystemTime(Date.now() + 40_000);
    tab.fire("online");
    await vi.waitFor(() => expect(tab.told).toEqual(["still signed in"]));
    expect(tab.pendingSignOut()).toBeNull();
    expect(tab.done).toEqual([]);
  });

  it("keeps a page from opening the entries until the server answers", async () => {
    const tab = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.isReachable = false;
    const later = await openTab();
    const settled = vi.fn();
    const settling = later.settleSignOut().then(settled);
    await vi.waitFor(() => expect(later.told).toEqual(["waiting"]));
    expect(settled).not.toHaveBeenCalled();
    expect(later.needsCleanup()).toBe(false);

    server = { sessionId: null, isReachable: true };
    later.fire("online");
    await settling;
    expect(later.needsCleanup()).toBe(true);
    expect(later.told).toEqual(["waiting", "not waiting"]);
  });

  it("is said in a tab with open entries, which closes once it's known", async () => {
    const tab = await openTab();
    const other = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.isReachable = false;
    other.fire("storage");
    await vi.waitFor(() => expect(other.told).toEqual(["failed: server"]));
    expect(other.done).toEqual([]);

    server = { sessionId: null, isReachable: true };
    other.fire("online");
    await vi.waitFor(() => expect(other.done).toContain("leave"));
  });

  it("is waited for while it's under way in another tab", async () => {
    const tab = await openTab();
    const later = await openTab();
    let settling = Promise.resolve();
    await tab.runLogout(async () => {
      tab.noteSignOut({ sessionId: "session", userId: "me" });
      settling = later.settleSignOut();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(later.pendingSignOut()).not.toBeNull();
      server.sessionId = null;
    });
    await settling;
    expect(later.needsCleanup()).toBe(true);
  });

  it("closes a tab that finds the session gone", async () => {
    const tab = await openTab();
    const other = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    await other.checkForLogout();
    await vi.waitFor(() => expect(other.done).toContain("leave"));
    expect(other.needsCleanup()).toBe(true);
  });
});

describe("what the server says about a sign-out", () => {
  it.each([
    ["signedIn", "session"],
    ["loggedOut", null],
    ["replaced", "a new session"],
  ])("is %s if the session is %s", async (outcome, sessionId) => {
    const tab = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.sessionId = sessionId;
    expect(await tab.askAboutSignOut()).toBe(outcome);
  });

  it("is unknown if it doesn't answer", async () => {
    const tab = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server = { sessionId: null, isReachable: false };
    expect(await tab.askAboutSignOut()).toBe("unknown");
  });

  it("is settled if another tab has found out, reachable or not", async () => {
    const [tab, other] = [await openTab(), await openTab()];
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server = { sessionId: null, isReachable: false };
    other.noteLogout();
    expect(await tab.askAboutSignOut()).toBe("settled");
    server.isReachable = true;
    expect(await tab.askAboutSignOut()).toBe("settled");
  });

  it("still depends on the session if another tab has dropped the note", async () => {
    const [tab, other] = [await openTab(), await openTab()];
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    other.forgetSignOut();
    expect(await tab.askAboutSignOut()).toBe("signedIn");
    server.sessionId = null;
    expect(await tab.askAboutSignOut()).toBe("loggedOut");
  });

  it("doesn't make a page log out whose note was dropped meanwhile", async () => {
    const [tab, later] = [await openTab(), await openTab()];
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.sessionId = null;
    server.onAsked = tab.forgetSignOut;
    await later.settleSignOut();
    expect(later.pendingSignOut()).toBeNull();
    expect(later.needsCleanup()).toBe(false);
  });

  it("isn't a logout for an open tab if someone has signed in since", async () => {
    const [tab, other] = [await openTab(), await openTab()];
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.sessionId = "a new session";
    other.fire("storage");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(other.done).toEqual([]);
    expect(other.needsCleanup()).toBe(false);
    // The page that they signed in on decides.
    expect(other.pendingSignOut()).not.toBeNull();
  });
});

describe("what happens while the user logs out in this tab", () => {
  it("closes it afterwards if another tab knew first", async () => {
    const [tab, other] = [await openTab(), await openTab()];
    await tab.runLogout(async () => {
      tab.noteSignOut({ sessionId: "session", userId: "me" });
      server.sessionId = null;
      other.noteLogout();
      tab.fire("storage");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(tab.done).toEqual([]);
    });
    await vi.waitFor(() => expect(tab.done).toContain("leave"));
  });

  it("is followed up if the end of its own sign-out isn't known", async () => {
    const tab = await openTab();
    await tab.runLogout(async () =>
      tab.noteSignOut({ sessionId: "session", userId: "me" })
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tab.done).toEqual([]);

    server.sessionId = null;
    tab.fire("online");
    await vi.waitFor(() => expect(tab.done).toContain("leave"));
  });

  it("closes it if its session was found to be over, though the server is gone", async () => {
    const tab = await openTab();
    await tab.runLogout(async () => {
      tab.noteSignOut({ sessionId: "session", userId: "me" });
      server.sessionId = null;
      tab.learnSession();
      await tab.checkForLogout();
      expect(tab.done).toEqual([]);
      server.isReachable = false;
    });
    await vi.waitFor(() => expect(tab.done).toContain("leave"));
  });

  it("doesn't close it if the session has only expired", async () => {
    const tab = await openTab();
    await tab.runLogout(async () => {
      server.sessionId = null;
      tab.learnSession();
      await tab.checkForLogout();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tab.done).toEqual([]);
  });

  it("makes an answer from before a new try worthless", async () => {
    const tab = await openTab();
    tab.noteSignOut({ sessionId: "session", userId: "me" });
    server.sessionId = null;
    let end = () => {};
    // This tab has started to ask when the user tries again.
    tab.fire("storage");
    const running = tab.runLogout(
      () => new Promise<void>((resolve) => (end = resolve))
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(tab.done).toEqual([]);
    server.sessionId = "session";
    end();
    await running;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(tab.done).toEqual([]);
  });
});

it("loads a page again that a logout closed, when Back brings it back", async () => {
  const tab = await openTab();
  tab.fire("pageshow", { persisted: true });
  expect(tab.done).toEqual([]);
  tab.leavePage();
  tab.fire("pageshow", { persisted: true });
  expect(tab.done).toEqual(["forget unsaved", "leave", "reload"]);

  const other = await openTab();
  other.noteLogout();
  other.fire("storage");
  await vi.waitFor(() => expect(other.done).toContain("leave"));
  other.fire("pageshow", { persisted: true });
  expect(other.done).toContain("reload");
});
