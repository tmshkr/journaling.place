// What a logout does in the other tabs, each with its own memory. They share
// the BroadcastChannel and localStorage.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

interface TabOptions {
  /** Text that can't be stored. */
  unsavedIds?: string[];
  /** Never finishes saving, or closing. */
  hangs?: boolean;
}

const stored = new Map<string, string>();
/** What the tabs share as the current key's salt. */
let storedSalt: string | null;
const channels: BroadcastChannel[] = [];

/** Opens a tab, which has nothing in memory yet. */
async function openTab({ unsavedIds = [], hangs = false }: TabOptions = {}) {
  const done: string[] = [];
  const step = async (name: string) => {
    done.push(name);
    if (hangs) await new Promise(() => {});
  };
  const window = Object.assign(new EventTarget(), {
    location: { assign: () => void done.push("reload") },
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
  vi.doMock("src/store", () => ({
    store: {
      dispatch: ({ type }) => type === "logout/hidePages" && done.push("hide"),
    },
  }));
  const tabs = await import("./logoutTabs");
  const marker = await import("./logoutMarker");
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
    checkForLogout: () => inTab(tabs.checkForLogout),
    fire(type: string) {
      const target = type === "resume" ? document : window;
      inTab(() => target.dispatchEvent(new Event(type)));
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
  const result = await tab.saveInOtherTabs();
  expect(result.unsavedIds.sort()).toEqual(["one", "two"]);
  expect(result.tabs).toHaveLength(2);
  expect(result.isComplete).toBe(true);
  expect(tab.done).toEqual([]);
  for (const other of others) expect(other.done).toEqual(["save"]);
});

it("says so if a tab doesn't finish saving", async () => {
  const tab = await openTab();
  await openTab({ hangs: true });
  const result = await skipTime(tab.saveInOtherTabs);
  expect(result.isComplete).toBe(false);
});

it("waits until the other tabs have closed the entries, which then reload", async () => {
  const tab = await openTab();
  const other = await openTab();
  const { tabs } = await tab.saveInOtherTabs();
  tab.noteLogout();
  expect(await tab.closeOtherTabs(tabs)).toBe(true);
  await vi.waitFor(() =>
    expect(other.done).toEqual([
      "save",
      "hide",
      "save",
      "close",
      "forget unsaved",
      "reload",
    ])
  );
});

it("says so if a tab doesn't close them", async () => {
  const tab = await openTab();
  await openTab({ hangs: true });
  const { tabs } = await skipTime(tab.saveInOtherTabs);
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
    await vi.waitFor(() => expect(other.done).toContain("reload"));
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
  expect(other.done).toContain("reload");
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
  await vi.waitFor(() => expect(tab.done).toContain("reload"));
});

it("closes a tab whose session has ended before the keys are removed", async () => {
  const tab = await openTab();
  const other = await openTab();
  tab.noteLogout();
  await other.checkForLogout();
  await vi.waitFor(() => expect(other.done).toContain("reload"));
});

it("leaves the tab in which the user logs out alone", async () => {
  const tab = await openTab();
  tab.noteLogout();
  await tab.closeOtherTabs([]);
  tab.fire("pageshow");
  await tab.checkForLogout();
  expect(tab.done).toEqual([]);
});
