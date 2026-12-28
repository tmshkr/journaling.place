import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as cipher from "./cipher";
import {
  closeJournal,
  isKeySet,
  setKey,
  unlockAgain,
} from "./crypto";
import * as keyring from "./keyring";
import passwordChange, {
  type PasswordChange,
} from "../store/passwordChange";
import { untilReady } from "./sync/ready";

const mocks = vi.hoisted(() => {
  const createStore = () => {
    const items = new Map<string, unknown>();
    return {
      items,
      getItem: async (name: string) => items.get(name) ?? null,
      setItem: vi.fn(async (name: string, value: unknown) => {
        items.set(name, value);
        return value;
      }),
      removeItem: async (name: string) => void items.delete(name),
      keys: async () => [...items.keys()],
      clear: async () => items.clear(),
      iterate: async (each: (value: unknown, name: string) => void) =>
        items.forEach(each),
    };
  };
  return {
    cryptoStore: createStore(),
    session: { user: null as any },
    refreshSession: vi.fn(),
    dispatch: vi.fn(),
    resetRpc: vi.fn(async () => {}),
    clearJournals: vi.fn(),
    account: {
      startAccount: vi.fn(async (userId: string) => {}),
      stopAccount: vi.fn(async () => {}),
    },
  };
});

vi.mock("src/services/localForage", () => ({
  cryptoStore: mocks.cryptoStore,
}));
vi.mock("src/services/authClient", () => ({
  getSessionUser: () => mocks.session.user,
  refreshSession: mocks.refreshSession,
}));
vi.mock("src/services/rpc", () => ({
  rpc: {},
  resetRpc: mocks.resetRpc,
}));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock("src/services/sync/account", () => mocks.account);
vi.mock("src/services/journal", () => ({ clearJournals: mocks.clearJournals }));

const { cryptoStore, session } = mocks;
const { startAccount, stopAccount } = mocks.account;

const newSalt = () => crypto.getRandomValues(new Uint8Array(16));
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const userWithSalt = (salt: Uint8Array) => ({
  id: "user",
  salt: Buffer.from(salt).toJSON(),
});

/** Stores a password's key as the current one, as entering it does. */
async function storeKey(password: string) {
  const salt = newSalt();
  await keyring.saveKey(await cipher.deriveKey(password, salt), salt);
  return salt;
}

const passwordIsAskedFor = () =>
  mocks.dispatch.mock.calls.some(
    ([{ payload }]) => payload?.name === "PasswordInput"
  );

/** Whether the app says that it waits for the server, or null if it never did. */
const isWaiting = () =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter(({ type }) => type === "network/setWaitingForServer")
    .pop()?.payload ?? null;

beforeEach(async () => {
  vi.clearAllMocks();
  const window = Object.assign(new EventTarget(), { crypto });
  vi.stubGlobal("window", window);
  mocks.refreshSession.mockResolvedValue(true);
  keyring.forgetKeys();
  cryptoStore.items.clear();
  // Its entries were the last ones opened, whatever the test before did.
  session.user = userWithSalt(newSalt());
});

describe("setKey", () => {
  it("uses the stored key when the salt is the server's, writing nothing", async () => {
    const salt = await storeKey("password");
    session.user = userWithSalt(salt);
    keyring.forgetKeys();
    cryptoStore.setItem.mockClear();

    await setKey();

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(cryptoStore.setItem).not.toHaveBeenCalled();
    expect(mocks.refreshSession).not.toHaveBeenCalled();
    expect(startAccount).toHaveBeenCalledWith("user");
  });

  it("refreshes a session that is older than the stored key", async () => {
    const oldSalt = await storeKey("old password");
    const salt = await storeKey("new password");
    session.user = userWithSalt(oldSalt);
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(salt);
      return true;
    });
    cryptoStore.setItem.mockClear();

    await setKey();

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(cryptoStore.setItem).not.toHaveBeenCalled();
  });

  it("adopts a kept key for the server's salt", async () => {
    const serverSalt = await storeKey("server's password");
    await storeKey("password");
    session.user = userWithSalt(serverSalt);
    // The reload confirms that the session's salt, though older than the stored
    // one, is the server's.
    mocks.refreshSession.mockResolvedValue(true);

    await setKey();

    expect(mocks.refreshSession).toHaveBeenCalled();
    expect(keyring.currentSalt()).toBe(base64(serverSalt));
    expect(cryptoStore.items.get("salt")).toEqual(serverSalt);
    expect(startAccount).toHaveBeenCalledWith("user");
  });

  it("asks for the password when it has no key for the server's salt", async () => {
    await storeKey("password");
    const entry = await keyring.encryptEntry("written offline");
    session.user = userWithSalt(newSalt());

    await setKey();

    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    await expect(keyring.decryptEntry(entry)).resolves.toBe("written offline");
  });

  // Encrypting with it would save entries that nothing could decrypt after a
  // logout, because the server never gets its salt.
  it("asks for a new password when the server has no salt for the stored key", async () => {
    await storeKey("another account's password");
    const entry = await keyring.encryptEntry("text");
    session.user = { id: "user" };

    await setKey();

    expect(mocks.refreshSession).toHaveBeenCalled();
    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    expect(startAccount).not.toHaveBeenCalled();
    await expect(keyring.decryptEntry(entry)).resolves.toBe("text");
  });

  it("leaves no key usable when a refresh ends signed out", async () => {
    await storeKey("password");
    session.user = userWithSalt(newSalt());
    mocks.refreshSession.mockImplementation(async () => {
      session.user = null;
      return false;
    });

    await setKey();

    expect(isKeySet()).toBe(false);
    expect(passwordIsAskedFor()).toBe(false);
  });

  it("uses the stored key when a refresh supplies its salt", async () => {
    const salt = await storeKey("password");
    session.user = { id: "user" };
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(salt);
      return true;
    });

    await setKey();

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(passwordIsAskedFor()).toBe(false);
  });

  it("asks a new account for a password", async () => {
    session.user = { id: "user" };

    await setKey();

    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    expect(mocks.refreshSession).not.toHaveBeenCalled();
  });
});

describe("unlockAgain, when the server says that the key is stale", () => {
  it("reloads the session, though it has the salt of the stored key", async () => {
    const oldSalt = await storeKey("password");
    session.user = userWithSalt(oldSalt);
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(newSalt());
      return true;
    });

    await unlockAgain();

    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    // Checking the password needs a connection with the new session.
    expect(mocks.resetRpc).toHaveBeenCalled();
  });

  it("goes on with a kept key", async () => {
    const salt = await storeKey("new password");
    const oldSalt = await storeKey("password");
    session.user = userWithSalt(oldSalt);
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(salt);
      return true;
    });

    await unlockAgain();

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(startAccount).toHaveBeenCalledWith("user");
  });
});

// The user may enter the password in one tab and go on in the other.
describe("while the password is asked for", () => {
  let salt: Uint8Array;
  beforeEach(async () => {
    salt = newSalt();
    session.user = userWithSalt(salt);
    await setKey();
    expect(passwordIsAskedFor()).toBe(true);
    mocks.dispatch.mockClear();
  });
  const focus = () => window.dispatchEvent(new Event("focus"));
  const modal = () =>
    mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter(({ type }) => type === "modal/setModal")
      .pop()?.payload;

  it("uses a key that another tab has added, once this one is looked at", async () => {
    const key = await cipher.deriveKey("password", salt);
    vi.resetModules();
    const otherTab = await import("./keyring");
    await otherTab.saveKey(key, salt);

    focus();
    await vi.waitFor(() => expect(startAccount).toHaveBeenCalledOnce());
    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(modal()).toMatchObject({ isVisible: false });
  });

  it("goes on asking if there is none", async () => {
    focus();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(modal()).toBeUndefined();
    expect(startAccount).not.toHaveBeenCalled();
  });
});

it("doesn't set the key of a call that was overtaken while reading it", async () => {
  const salt = await storeKey("password");
  session.user = userWithSalt(salt);
  keyring.forgetKeys();
  const { adoptKeyFor } = keyring;
  let closing: Promise<void> | undefined;
  const adopting = vi
    .spyOn(keyring, "adoptKeyFor")
    .mockImplementation((...args) => {
      session.user = null;
      closing = closeJournal();
      return adoptKeyFor(...args);
    });
  await setKey();
  await closing;
  adopting.mockRestore();
  expect(closing).toBeDefined();
  expect(isKeySet()).toBe(false);
});

it("finds a key that another tab has added in two tabs at once, without asking", async () => {
  const oldSalt = await storeKey("password");
  const salt = newSalt();
  await keyring.addPendingKey({
    salt: base64(salt),
    key: await cipher.deriveKey("new password", salt),
    userId: "user",
    from: base64(oldSalt),
    sentAt: Date.now(),
  });
  session.user = userWithSalt(oldSalt);
  mocks.refreshSession.mockImplementation(async () => {
    session.user = userWithSalt(salt);
    return true;
  });
  vi.resetModules();
  const otherTab = {
    crypto: await import("./crypto"),
    keyring: await import("./keyring"),
  };
  const entry = await keyring.encryptEntry("before");

  await Promise.all([unlockAgain(), otherTab.crypto.unlockAgain()]);

  for (const tab of [keyring, otherTab.keyring]) {
    expect(tab.currentSalt()).toBe(base64(salt));
    await expect(tab.decryptEntry(entry)).resolves.toBe("before");
  }
  expect(cryptoStore.items.get("salt")).toEqual(salt);
  expect(cryptoStore.items.get("key")).toBe(
    cryptoStore.items.get(`keyring:${base64(salt)}`)
  );
  expect(passwordIsAskedFor()).toBe(false);
});

it("closes the last account's entries before another's key is used", async () => {
  session.user = userWithSalt(await storeKey("password"));
  await setKey();
  expect(stopAccount).not.toHaveBeenCalled();

  session.user = { id: "another", salt: null };
  await setKey();
  expect(stopAccount).toHaveBeenCalled();
  expect(isKeySet()).toBe(false);
});

describe("when another account signs in in another tab", () => {
  beforeEach(async () => {
    session.user = userWithSalt(await storeKey("password"));
    await setKey();
    vi.clearAllMocks();
  });

  it("closes the last one, also if only a refresh tells", async () => {
    mocks.refreshSession.mockImplementation(async () => {
      session.user = { ...userWithSalt(newSalt()), id: "another" };
      return true;
    });
    mocks.account.stopAccount.mockImplementationOnce(async () => {
      expect(passwordIsAskedFor()).toBe(false);
    });

    await unlockAgain();

    expect(mocks.clearJournals).toHaveBeenCalled();
    expect(stopAccount).toHaveBeenCalledOnce();
    expect(isKeySet()).toBe(false);
    // The connection still has the last one's session.
    expect(mocks.resetRpc).toHaveBeenCalled();
    expect(passwordIsAskedFor()).toBe(true);
    expect(startAccount).not.toHaveBeenCalled();
  });

  it("forgets the keys and the entries when nobody is signed in any more", async () => {
    const entry = await keyring.encryptEntry("text");
    session.user = null;
    await closeJournal();
    expect(mocks.clearJournals).toHaveBeenCalled();
    expect(stopAccount).toHaveBeenCalledOnce();
    await expect(keyring.decryptEntry(entry)).rejects.toThrow("No key");
  });
});

describe("when the entries can't be opened", () => {
  beforeEach(async () => {
    session.user = userWithSalt(await storeKey("password"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("tries again, waiting longer each time, and fails writes meanwhile", async () => {
    for (let i = 0; i < 3; i++) {
      startAccount.mockRejectedValueOnce(new Error("broken"));
    }
    await setKey();
    await expect(untilReady()).rejects.toThrow("broken");

    let attempts = 1;
    for (const delay of [1000, 2000, 4000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(startAccount).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(startAccount).toHaveBeenCalledTimes(++attempts);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(startAccount).toHaveBeenCalledTimes(4);
  });

  it("does so too if even the keys can't be read", async () => {
    const getItem = vi
      .spyOn(cryptoStore, "getItem")
      .mockRejectedValue(new Error("blocked"));
    await setKey();
    await expect(untilReady()).rejects.toThrow("blocked");

    getItem.mockRestore();
    await vi.advanceTimersByTimeAsync(1000);
    expect(startAccount).toHaveBeenCalledOnce();
  });
});

// Another tab has stored a newer key, and the session can't be reloaded, so it
// may be the session that is out of date.
describe("setKey, when the session can't be refreshed", () => {
  let oldSalt: Uint8Array;
  let salt: Uint8Array;

  beforeEach(async () => {
    oldSalt = await storeKey("old password");
    salt = await storeKey("new password");
    session.user = userWithSalt(oldSalt);
    mocks.refreshSession.mockResolvedValue(false);
    cryptoStore.setItem.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => vi.useRealTimers());

  const recover = () =>
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(salt);
      return true;
    });

  function expectNothingDecided() {
    expect(isKeySet()).toBe(false);
    expect(cryptoStore.setItem).not.toHaveBeenCalled();
    expect(keyring.hasKeyFor(base64(oldSalt))).toBe(true);
    expect(keyring.hasKeyFor(base64(salt))).toBe(true);
    expect(passwordIsAskedFor()).toBe(false);
    expect(startAccount).not.toHaveBeenCalled();
  }

  it("changes nothing, and waits twice as long after each failure", async () => {
    const call = setKey();
    // Not vi.waitFor, which would move the clock on as it polls.
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.refreshSession).toHaveBeenCalledTimes(1);
    expectNothingDecided();
    expect(isWaiting()).toBe(true);

    let calls = 1;
    for (const delay of [1, 2, 4, 8, 16, 30, 30]) {
      await vi.advanceTimersByTimeAsync(delay * 1000 - 1);
      expect(mocks.refreshSession).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(mocks.refreshSession).toHaveBeenCalledTimes(++calls);
    }
    expectNothingDecided();

    recover();
    await vi.advanceTimersByTimeAsync(30_000);
    await call;
    expect(isWaiting()).toBe(false);
  });

  it("tries again as soon as the browser is online", async () => {
    const call = setKey();
    await vi.advanceTimersByTimeAsync(20_000);
    const calls = mocks.refreshSession.mock.calls.length;
    recover();
    window.dispatchEvent(new Event("online"));
    await call;
    expect(mocks.refreshSession).toHaveBeenCalledTimes(calls + 1);
    expect(keyring.currentSalt()).toBe(base64(salt));
  });

  it("adopts the other tab's key once a refresh succeeds", async () => {
    const call = setKey();
    await vi.waitFor(() => expect(mocks.refreshSession).toHaveBeenCalled());
    recover();
    await vi.advanceTimersByTimeAsync(1000);
    await call;

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(cryptoStore.setItem).not.toHaveBeenCalled();
    expect(startAccount).toHaveBeenCalledTimes(1);
  });

  it("stops retrying once the user is signed out", async () => {
    const call = setKey();
    await vi.waitFor(() => expect(mocks.refreshSession).toHaveBeenCalled());
    session.user = null;
    await vi.advanceTimersByTimeAsync(60_000);
    await call;

    expect(isWaiting()).toBe(false);
    expect(mocks.refreshSession).toHaveBeenCalledTimes(1);
    expectNothingDecided();
  });

  it("ends in one result when it is called again meanwhile", async () => {
    const first = setKey();
    await vi.waitFor(() =>
      expect(mocks.refreshSession).toHaveBeenCalledTimes(1)
    );
    const second = setKey();
    await vi.waitFor(() =>
      expect(mocks.refreshSession).toHaveBeenCalledTimes(2)
    );
    recover();
    await vi.advanceTimersByTimeAsync(60_000);
    await Promise.all([first, second]);

    expect(mocks.refreshSession).toHaveBeenCalledTimes(3);
    expect(startAccount).toHaveBeenCalledTimes(1);
  });

  it("drops the answer of a call that a newer one has overtaken", async () => {
    let answerFirst = (refreshed: boolean) => {};
    mocks.refreshSession.mockImplementationOnce(
      () => new Promise((resolve) => (answerFirst = resolve))
    );
    const first = setKey();
    await vi.waitFor(() => expect(mocks.refreshSession).toHaveBeenCalled());

    session.user = userWithSalt(salt);
    await setKey();
    session.user = userWithSalt(oldSalt);
    answerFirst(true);
    await first;

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(cryptoStore.setItem).not.toHaveBeenCalled();
    expect(startAccount).toHaveBeenCalledTimes(1);
  });
});

describe("a password change that this tab didn't hear about", () => {
  const MINUTE = 60_000;
  let from: string;
  let salt: Uint8Array;

  const outcome = () =>
    mocks.dispatch.mock.calls.reduce<PasswordChange | null>(
      (state, [action]) => passwordChange(state, action),
      null
    );
  const isPending = (salt: Uint8Array) =>
    cryptoStore.items.has(`pending:${base64(salt)}`);
  /** What a tab stores before it asks the server for the change. */
  async function askForChange({
    userId = "user",
    basedOn = from,
    sentAt = Date.now(),
  } = {}) {
    const bytes = newSalt();
    await keyring.addPendingKey({
      salt: base64(bytes),
      key: await cipher.deriveKey("new password", bytes),
      userId,
      from: basedOn,
      sentAt,
    });
    return bytes;
  }

  beforeEach(async () => {
    const oldSalt = await storeKey("password");
    from = base64(oldSalt);
    session.user = userWithSalt(oldSalt);
    salt = await askForChange();
  });
  afterEach(async () => {
    // Ends what still waits for the outcome.
    session.user = null;
    window.dispatchEvent(new Event("online"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it("is reported as done if the server has its salt", async () => {
    session.user = userWithSalt(salt);
    await setKey();
    await vi.waitFor(() => expect(outcome()).toEqual({ status: "changed" }));
    expect(isPending(salt)).toBe(false);
  });

  it("isn't known while the server may still carry it out", async () => {
    await setKey();
    await vi.waitFor(() => expect(outcome()).toEqual({ status: "unknown" }));
    expect(isPending(salt)).toBe(true);

    vi.resetModules();
    const otherTab = await import("./keyring");
    await otherTab.adoptKeyFor(base64(salt));
    await vi.waitFor(() => expect(outcome()).toEqual({ status: "changed" }), {
      timeout: 3000,
    });
  });

  it("is reported as not done if another tab hears that it was refused", async () => {
    await setKey();
    await vi.waitFor(() => expect(outcome()).toEqual({ status: "unknown" }));
    await keyring.discardPendingKey(base64(salt));
    await vi.waitFor(
      () => expect(outcome()).toMatchObject({ status: "unchanged" }),
      { timeout: 3000 }
    );
  });

  it("is reported as not done, once, when it's too late for it", async () => {
    await keyring.discardPendingKey(base64(salt));
    salt = await askForChange({ sentAt: Date.now() - 6 * MINUTE });
    await setKey();
    await vi.waitFor(() =>
      expect(outcome()).toMatchObject({ status: "unchanged" })
    );
    // From the server, and not from the session that this tab had.
    expect(mocks.refreshSession).toHaveBeenCalled();

    mocks.dispatch.mockClear();
    await setKey();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(outcome()).toBeNull();

    // It still finds the key if that was wrong.
    session.user = userWithSalt(salt);
    await setKey();
    await vi.waitFor(() => expect(outcome()).toEqual({ status: "changed" }));
    expect(passwordIsAskedFor()).toBe(false);
  });

  it("is forgotten after a later change, because it can only be refused now", async () => {
    const later = await storeKey("later password");
    const next = await askForChange({ basedOn: base64(later) });
    const another = await askForChange({ userId: "another" });
    session.user = userWithSalt(later);
    await setKey();

    await vi.waitFor(() => expect(isPending(salt)).toBe(false));
    await keyring.dropUnusedKeys(new Set());
    expect(cryptoStore.items.has(`keyring:${base64(salt)}`)).toBe(false);
    // One that is based on the later one may still happen, as may another
    // account's.
    expect(isPending(next)).toBe(true);
    expect(isPending(another)).toBe(true);
  });

  it("is no longer shown to someone who has signed out", async () => {
    await setKey();
    await vi.waitFor(() => expect(outcome()).toEqual({ status: "unknown" }));
    session.user = null;
    await closeJournal();
    expect(outcome()).toBeNull();
  });
});
