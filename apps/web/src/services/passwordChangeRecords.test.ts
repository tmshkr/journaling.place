// What several tabs tell the user, each with its own session and store. They
// share what is stored, and the server.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import reducer, { passwordNotices } from "../store/passwordChange";
import { FakeLocks } from "./fakeLocks";
import { cryptoItems, cryptoStore } from "./sync/memoryStorage";

const newSalt = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");

/** Who is signed in in the browser, and the salt that the server has. */
let server: { id: string; salt: string };
let isOffline: boolean;
/** Runs after the server has read the session, and before a tab has it. */
let beforeSession: (() => Promise<void>) | null;
let from: string;
let salt: string;
const tabs: { close(): void }[] = [];

/** Opens a tab, or, as nothing in memory is kept, reloads one. */
async function openTab() {
  const load = () => ({
    id: server.id,
    salt: Buffer.from(server.salt, "base64").toJSON(),
  });
  let user: ReturnType<typeof load> | null = load();
  let state = reducer(undefined, { type: "init" });
  vi.resetModules();
  vi.doMock("src/services/localForage", () => ({ cryptoStore }));
  vi.doMock("src/services/authClient", () => ({
    getSessionUser: () => user,
    refreshSession: async () => {
      if (isOffline) return false;
      const loaded = load();
      const happen = beforeSession;
      beforeSession = null;
      await happen?.();
      if (user) user = loaded;
      return true;
    },
  }));
  vi.doMock("src/store", () => ({
    store: { dispatch: (action) => (state = reducer(state, action)) },
  }));
  const records = await import("./passwordChangeRecords");
  const keyring = await import("./keyring");
  const onNewKey = vi.fn();
  await records.openPasswordChanges({ onNewKey });

  const notices = () =>
    passwordNotices({
      ...state,
      userId: user!.id,
      serverSalt: Buffer.from(user!.salt.data).toString("base64"),
    });
  const tab = {
    keyring,
    /** Called when the tab has to look for the server's key. */
    onNewKey,
    tellOtherTabs: records.tellOtherTabs,
    /** Whether its session has the server's salt. */
    isRefreshed: () =>
      Buffer.from(user!.salt.data).toString("base64") === server.salt,
    told: () => notices().map(({ status }) => status),
    refresh: records.refreshServerSalt,
    passwordChangeState: records.passwordChangeState,
    noteRunning: records.noteRunning,
    beConfirmed: () =>
      records.writeChanges(() =>
        keyring.updateChange(salt, { isConfirmed: true })
      ),
    dismiss: () => records.dismissNotice(notices()[0]),
    /** Stores a change, as the tab that asks the server for it does. */
    askForChange: () =>
      records.writeChanges(async () =>
        keyring.addPendingKey(
          { userId: server.id, from, salt },
          {} as CryptoKey
        )
      ),
    beRefused: () =>
      records.writeChanges(() =>
        keyring.saveChange({
          userId: server.id,
          from,
          salt,
          refusal: { reason: "No connection" },
        })
      ),
    // It goes on listening otherwise, as nothing closes its channel.
    close: () => void (user = null),
  };
  tabs.push(tab);
  return tab;
}

const all = (tabs: { told(): string[] }[], ...expected: string[]) =>
  vi.waitFor(() => {
    for (const tab of tabs) expect(tab.told()).toEqual(expected);
  });

beforeEach(() => {
  cryptoItems.clear();
  isOffline = false;
  beforeSession = null;
  from = newSalt();
  salt = newSalt();
  server = { id: "user", salt: from };
});
afterEach(() => tabs.splice(0).forEach((tab) => tab.close()));

describe("in two tabs", () => {
  it("both tell of a change, whichever of them found out", async () => {
    const [asked, other] = [await openTab(), await openTab()];
    await asked.askForChange();
    await all([asked, other], "unknown");
    server.salt = salt;
    await other.refresh();
    await all([asked, other], "changed");
    await all([await openTab()], "changed");
  });

  it("neither goes on saying that the old password is valid once one changes it", async () => {
    const [refused, other] = [await openTab(), await openTab()];
    await refused.beRefused();
    await all([refused, other], "unchanged");
    salt = newSalt();
    await other.askForChange();
    server.salt = salt;
    await other.refresh();
    await all([refused, other], "changed");
  });

  it("both forget a change when another device changes the password", async () => {
    const [asked, other] = [await openTab(), await openTab()];
    await asked.askForChange();
    await all([asked, other], "unknown");
    server.salt = newSalt();
    await asked.refresh();
    await all([asked, other]);
    expect([...cryptoItems.keys()]).toEqual([`keyring:${salt}`]);
  });

  it("tell of a change that the other one showed as unknown for long", async () => {
    const [asked, other] = [await openTab(), await openTab()];
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 86_400_000 });
    await asked.askForChange();
    await all([asked, other], "unknown");
    vi.useRealTimers();
    await other.refresh();
    expect(other.told()).toEqual(["unknown"]);
    server.salt = salt;
    await asked.refresh();
    await all([asked, other], "changed");
  });

  it("a notice that is dismissed in one is gone in both, also after a reload", async () => {
    const [one, other] = [await openTab(), await openTab()];
    await one.askForChange();
    await all([one, other], "unknown");
    await one.dismiss();
    await all([one, other]);

    server.salt = salt;
    await one.refresh();
    await all([one, other], "changed");
    await other.dismiss();
    await all([one, other]);
    await one.refresh();
    await all([one, other, await openTab()]);
  });
});

describe("after a reload", () => {
  it.each([
    ["unknown", () => {}],
    ["changed", () => void (server.salt = salt)],
  ])("a change is still %s", async (status, happen) => {
    await (await openTab()).askForChange();
    happen();
    await all([await openTab()], status);
  });

  it("a refusal is still told, until it's dismissed", async () => {
    await (await openTab()).beRefused();
    const tab = await openTab();
    expect(tab.told()).toEqual(["unchanged"]);
    await tab.dismiss();
    expect(tab.told()).toEqual([]);
    expect((await openTab()).told()).toEqual([]);
  });

  it("nothing is told of a change before a later one, and it's forgotten", async () => {
    await (await openTab()).askForChange();
    server.salt = newSalt();
    const tab = await openTab();
    expect(tab.told()).toEqual([]);
    expect(cryptoItems.has(`change:${salt}`)).toBe(false);
  });
});

it("keeps a change while the server can't be asked", async () => {
  const tab = await openTab();
  await tab.askForChange();
  server.salt = newSalt();
  isOffline = true;
  await expect(tab.refresh()).resolves.toBe(false);
  expect(tab.told()).toEqual(["unknown"]);
});

it("keeps a change that is newer than the session, until the server is asked", async () => {
  const tab = await openTab();
  // Another tab has changed the password, and then asks for another change.
  from = newSalt();
  await (await openTab()).askForChange();
  isOffline = true;
  await tab.refresh();
  expect(cryptoItems.has(`change:${salt}`)).toBe(true);
});

it("keeps a change that is added while an older salt is read", async () => {
  const tab = await openTab();
  const other = await openTab();
  // The server's answer is on its way when another tab goes on from a newer salt.
  const keys = vi.spyOn(cryptoStore, "keys").mockImplementationOnce(async () => {
    keys.mockRestore();
    const listed = [...cryptoItems.keys()];
    from = newSalt();
    await other.askForChange();
    return listed;
  });
  await tab.refresh();
  expect(cryptoItems.has(`change:${salt}`)).toBe(true);
});

it("keeps a change that is added after the server has read an older salt", async () => {
  const tab = await openTab();
  const other = await openTab();
  beforeSession = async () => {
    from = newSalt();
    await other.askForChange();
  };
  await tab.refresh();
  expect(cryptoItems.has(`change:${salt}`)).toBe(true);
});

it("keeps a change if someone else turns out to be signed in", async () => {
  const tab = await openTab();
  await tab.askForChange();
  server = { id: "another", salt: newSalt() };
  await tab.refresh();
  expect(cryptoItems.has(`change:${salt}`)).toBe(true);
});

it("tells another account nothing, and keeps the change", async () => {
  await (await openTab()).askForChange();
  server = { id: "another", salt: newSalt() };
  const tab = await openTab();
  await tab.refresh();
  expect(tab.told()).toEqual([]);
  expect(cryptoItems.has(`change:${salt}`)).toBe(true);
});

// Only one tab syncs, and is told by the server that its key is an old one.
describe("when another device changes the password", () => {
  const use = async (tab: Awaited<ReturnType<typeof openTab>>, salt: string) =>
    tab.keyring.saveKey(
      await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]),
      new Uint8Array(Buffer.from(salt, "base64"))
    );

  it("a tab that finds out has every other one look for the key", async () => {
    const [one, other] = [await openTab(), await openTab()];
    await use(one, from);
    await use(other, from);
    server.salt = salt;
    // Even if its session was already reloaded.
    one.tellOtherTabs();
    await vi.waitFor(() => expect(other.onNewKey).toHaveBeenCalled());
  });

  it("a tab that asks for the password looks again only once there is a key", async () => {
    const [one, other] = [await openTab(), await openTab()];
    server.salt = salt;
    one.tellOtherTabs();
    await vi.waitFor(() => expect(other.isRefreshed()).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(other.onNewKey).not.toHaveBeenCalled();

    await use(one, salt);
    one.tellOtherTabs();
    await vi.waitFor(() => expect(other.onNewKey).toHaveBeenCalled());
  });

  it("a tab that has the server's key goes on", async () => {
    const [one, other] = [await openTab(), await openTab()];
    await use(other, from);
    const entry = vi.spyOn(other.keyring, "currentSalt");
    one.tellOtherTabs();
    await vi.waitFor(() => expect(entry).toHaveBeenCalled());
    expect(other.onNewKey).not.toHaveBeenCalled();
  });
});

describe("what a logout has to know about a password change", () => {
  it("is whether one is under way, in any tab", async () => {
    vi.stubGlobal("navigator", { locks: new FakeLocks() });
    const [one, two] = [await openTab(), await openTab()];
    const end = one.noteRunning();
    expect(await one.passwordChangeState()).toBe("running");
    expect(await two.passwordChangeState()).toBe("running");
    end();
    await vi.waitFor(async () =>
      expect(await two.passwordChangeState()).toBe("none")
    );
    vi.unstubAllGlobals();
  });

  it("isn't affected by one that the server has confirmed", async () => {
    const tab = await openTab();
    await tab.askForChange();
    salt = newSalt();
    await tab.askForChange();
    isOffline = true;
    await tab.beConfirmed();
    expect(await tab.passwordChangeState()).toBe("none");
  });

  it("is whether one may still go through, though the user has dismissed that", async () => {
    const tab = await openTab();
    await tab.askForChange();
    expect(await tab.passwordChangeState()).toBe("unknown");
    await tab.dismiss();
    expect(await tab.passwordChangeState()).toBe("unknown");
    await tab.beRefused();
    expect(await tab.passwordChangeState()).toBe("none");
  });
});
