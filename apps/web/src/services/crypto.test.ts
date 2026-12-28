import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as cipher from "./cipher";
import {
  changePassword,
  closeJournal,
  isKeySet,
  setKey,
  UnsyncedEntriesError,
} from "./crypto";
import * as keyring from "./keyring";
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
    pull: vi.fn(),
    updatePassword: vi.fn(),
    account: {
      startAccount: vi.fn(async (userId: string) => {}),
      stopAccount: vi.fn(async () => {}),
      pauseSyncing: vi.fn(async () => {}),
      countUnsynced: vi.fn(async () => 0),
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
  rpc: {
    sync: { pull: mocks.pull },
    user: { updatePassword: mocks.updatePassword },
  },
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

describe("setKey, when the server says that the key is stale", () => {
  it("reloads the session, though it has the salt of the stored key", async () => {
    const oldSalt = await storeKey("password");
    session.user = userWithSalt(oldSalt);
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(newSalt());
      return true;
    });

    await setKey({ isStale: true });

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

    await setKey({ isStale: true });

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(startAccount).toHaveBeenCalledWith("user");
  });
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

    await setKey({ isStale: true });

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

describe("changePassword", () => {
  let salt: Uint8Array;
  beforeEach(async () => {
    salt = await storeKey("password");
    session.user = userWithSalt(salt);
    await setKey();
    vi.clearAllMocks();
  });

  /** Serves these entries in pages, as the server does. */
  async function serve(...texts: string[]) {
    const entries = await Promise.all(
      texts.map(async (text, i) => ({
        ...(await keyring.encryptEntry(text)),
        id: `entry${i}`,
        status: "ACTIVE",
      }))
    );
    mocks.pull.mockImplementation(async ({ after, limit }) => {
      const page = entries.slice(after, after + limit);
      return { entries: page, checkpoint: after + page.length };
    });
  }

  it("sends every entry encrypted with the new key, and syncs again", async () => {
    const texts = Array.from({ length: 45 }, (_, i) => `text ${i}`);
    await serve(...texts);
    mocks.updatePassword.mockImplementation(async (sent) => {
      session.user = { id: "user", salt: sent.salt };
    });

    await changePassword("password", "new password");

    const [sent] = mocks.updatePassword.mock.lastCall!;
    const key = await cipher.deriveKey(
      "new password",
      new Uint8Array(sent.salt.data)
    );
    const decrypted = await Promise.all(
      sent.journals.map(({ ciphertext, iv }) =>
        cipher.decrypt(
          new Uint8Array(ciphertext.data).buffer,
          new Uint8Array(iv.data),
          key
        )
      )
    );
    expect(decrypted).toEqual(texts);
    expect(keyring.currentSalt()).toBe(
      Buffer.from(sent.salt.data).toString("base64")
    );
    expect(startAccount).toHaveBeenLastCalledWith("user");
  });

  it("refuses while an edit isn't synced", async () => {
    mocks.account.countUnsynced.mockResolvedValueOnce(1);
    await expect(
      changePassword("password", "new password")
    ).rejects.toBeInstanceOf(UnsyncedEntriesError);
    expect(mocks.updatePassword).not.toHaveBeenCalled();
    expect(mocks.account.pauseSyncing).not.toHaveBeenCalled();
  });

  it("refuses the wrong password", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(changePassword("wrong", "new password")).rejects.toThrow(
      "Incorrect password"
    );
  });

  it("goes on with the old key when the server refuses", async () => {
    await serve("text");
    mocks.updatePassword.mockRejectedValue(new Error("refused"));
    await expect(changePassword("password", "new password")).rejects.toThrow(
      "refused"
    );
    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(startAccount).toHaveBeenLastCalledWith("user");
  });

  // The server has the new salt then, and nothing else could derive its key
  // without asking for the password.
  it("keeps the new key when the reply is lost", async () => {
    await serve("text");
    let sentSalt = "";
    mocks.updatePassword.mockImplementation(async (sent) => {
      sentSalt = Buffer.from(sent.salt.data).toString("base64");
      throw new Error("lost");
    });
    await expect(changePassword("password", "new password")).rejects.toThrow();
    expect(keyring.hasKeyFor(sentSalt)).toBe(true);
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
