import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as cipher from "./cipher";
import {
  closeJournal,
  createKey,
  hidePasswordPrompt,
  isKeySet,
  keepForUnsavedText,
  setKey,
  unlockAgain,
} from "./crypto";
import { canDecrypt, createKeyCheck } from "./keyCheck";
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
    closeRpc: vi.fn(),
    clearJournals: vi.fn(),
    account: {
      startAccount: vi.fn(async (userId: string) => {}),
      stopAccount: vi.fn(async () => {}),
      pauseSyncing: vi.fn(async () => {}),
      openWithoutSyncing: vi.fn(async (_userId: string) => {}),
      findSamples: vi.fn(
        async (
          _salt: string
        ): Promise<{ ciphertext: string; iv: string }[]> => []
      ),
    },
    logoutTabs: {
      runLogout: vi.fn(async (task: () => Promise<void>) => {
        await task();
        return true;
      }),
      /** Another tab has text that it can't store. */
      isTextLeft: false,
      saveInOtherTabs: vi.fn(async () => ({
        tabs: [],
        unsavedIds: [],
        isComplete: true,
      })),
      closeOtherTabs: vi.fn(async () => true),
    },
    getTestJournals: vi.fn(async (): Promise<any[]> => []),
    getKeyCheck: vi.fn(),
    addKeyCheck: vi.fn(),
    setSalt: vi.fn(async (_input: any) => "OK"),
  };
});

vi.mock("src/services/localForage", () => ({
  cryptoStore: mocks.cryptoStore,
}));
vi.mock("src/services/authClient", () => ({
  getSessionUser: () => mocks.session.user,
  getAccountUser: () => ({ id: "user" }),
  refreshSession: mocks.refreshSession,
}));
vi.mock("src/services/rpc", () => ({
  rpc: {
    journal: { getTestJournals: mocks.getTestJournals },
    sync: { getKeyCheck: mocks.getKeyCheck, addKeyCheck: mocks.addKeyCheck },
    user: { setSalt: mocks.setSalt },
  },
  resetRpc: mocks.resetRpc,
  closeRpc: mocks.closeRpc,
}));
vi.mock("src/services/locks", async (load) => ({
  ...(await load<typeof import("./locks")>()),
  hasLocks: () => true,
  tabsWithUnsavedText: async () =>
    mocks.logoutTabs.isTextLeft ? ["other"] : [],
}));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock("src/services/sync/account", () => mocks.account);
vi.mock("src/services/journal", () => ({ clearJournals: mocks.clearJournals }));
vi.mock("src/services/logoutTabs", () => mocks.logoutTabs);

const { cryptoStore, session } = mocks;
const { startAccount, stopAccount } = mocks.account;

const newSalt = () => crypto.getRandomValues(new Uint8Array(16));
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const userWithSalt = (salt: Uint8Array) => ({
  id: "user",
  salt: Buffer.from(salt).toJSON(),
});

/** Stores a password's key as the current one, as entering it does. */
async function storeKey(password: string, userId = "user") {
  await keyring.setKeysOwner(userId);
  const salt = newSalt();
  await keyring.saveKey(await cipher.deriveKey(password, salt), salt);
  return salt;
}

const passwordIsAskedFor = () =>
  mocks.dispatch.mock.calls.some(
    ([{ payload }]) => payload?.name === "PasswordInput"
  );

/** Where another tab says that the password was changed. */
let channel: { onmessage(): void } | undefined;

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
  // Or the tab that a test opened would go on answering in the next ones.
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      constructor() {
        channel = this;
      }
      onmessage() {}
      postMessage() {}
    }
  );
  mocks.refreshSession.mockResolvedValue(true);
  mocks.getKeyCheck.mockImplementation(async () => ({
    salt: base64(session.user.salt.data),
    keyCheck: null,
  }));
  mocks.addKeyCheck.mockImplementation(async (input) => input);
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
    await storeKey("password");
    session.user = { id: "user" };

    await setKey();

    expect(mocks.refreshSession).toHaveBeenCalled();
    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    expect(startAccount).not.toHaveBeenCalled();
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

describe("setKey, with the keys of another account on this device", () => {
  const other = () => ({ ...userWithSalt(newSalt()), id: "another" });
  const keys = () =>
    [...cryptoStore.items.keys()].filter((name) => name !== "owner");
  const isBlocked = () =>
    mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter(({ type }) => type === "logout/setWaitingForOtherTab")
      .pop()?.payload ?? null;
  beforeEach(async () => {
    await storeKey("password");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => void vi.useRealTimers());

  it("removes them before it asks for the password", async () => {
    const entry = await keyring.encryptEntry("text");
    session.user = other();
    await setKey();
    expect(passwordIsAskedFor()).toBe(true);
    expect(keys()).toEqual([]);
    await expect(keyring.decryptEntry(entry)).rejects.toThrow(
      keyring.UnknownKeyError
    );
    expect(await keyring.getKeysOwner()).toBe("another");
  });

  it("keeps them, unused, until the server has said who is signed in", async () => {
    vi.useFakeTimers();
    const entry = await keyring.encryptEntry("text");
    keyring.forgetKeys();
    const before = keys();
    const mine = session.user;
    session.user = other();
    mocks.refreshSession.mockResolvedValueOnce(false);
    const call = setKey();
    await vi.advanceTimersByTimeAsync(500);
    expect(keys()).toEqual(before);
    await expect(keyring.decryptEntry(entry)).rejects.toThrow();

    // It only looked like another one.
    mocks.refreshSession.mockImplementation(async () => {
      session.user = mine;
      return true;
    });
    await vi.advanceTimersByTimeAsync(1000);
    await call;
    expect(keys()).toEqual(before);
    expect(await keyring.getKeysOwner()).toBe("user");
  });

  it("says that another tab has text of that account, and tries again soon", async () => {
    vi.useFakeTimers();
    const before = keys();
    session.user = other();
    mocks.logoutTabs.isTextLeft = true;
    await setKey();
    await vi.advanceTimersByTimeAsync(20_000);
    // Each time, the other tabs can't be written in for a moment.
    expect(mocks.logoutTabs.saveInOtherTabs).toHaveBeenCalledOnce();
    expect(isBlocked()).toBe(true);
    expect(passwordIsAskedFor()).toBe(false);
    expect(keys()).toEqual(before);

    mocks.logoutTabs.isTextLeft = false;
    await vi.advanceTimersByTimeAsync(2000);
    expect(isBlocked()).toBe(false);
    expect(passwordIsAskedFor()).toBe(true);
    expect(keys()).toEqual([]);
  });
});

it("goes on saying so while another tab is busy with it", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await storeKey("password");
  session.user = { ...userWithSalt(newSalt()), id: "another" };
  const blocked = () =>
    mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter(({ type }) => type === "logout/setWaitingForOtherTab")
      .pop()?.payload;
  mocks.logoutTabs.isTextLeft = true;
  await setKey();
  mocks.logoutTabs.isTextLeft = false;
  mocks.logoutTabs.runLogout.mockResolvedValueOnce(false);
  await vi.advanceTimersByTimeAsync(2500);
  expect(blocked()).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  expect(blocked()).toBe(false);
  vi.useRealTimers();
});

describe("keepForUnsavedText", () => {
  const { openWithoutSyncing, pauseSyncing } = mocks.account;

  it("goes on storing with the key in memory, without the other's session", async () => {
    session.user = userWithSalt(await storeKey("password"));
    await setKey();
    const salt = keyring.currentSalt();
    mocks.clearJournals.mockClear();
    session.user = null;
    await keepForUnsavedText();
    expect(mocks.closeRpc).toHaveBeenCalled();
    expect(pauseSyncing).toHaveBeenCalled();
    expect(openWithoutSyncing).toHaveBeenCalledWith("user");
    expect(keyring.currentSalt()).toBe(salt);
    expect(mocks.clearJournals).not.toHaveBeenCalled();
  });

  // The session is found to be another's because the key looked stale.
  it("uses the stored key again if the app was looking for a newer one", async () => {
    const salt = await storeKey("password");
    session.user = userWithSalt(salt);
    await setKey();
    mocks.refreshSession.mockImplementationOnce(async () => {
      session.user = null;
      return true;
    });
    await unlockAgain();
    expect(isKeySet()).toBe(false);
    await keepForUnsavedText();
    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(openWithoutSyncing).toHaveBeenCalledWith("user");
  });

  it("never uses another account's key", async () => {
    await storeKey("password", "another");
    keyring.forgetKeys();
    session.user = null;
    await keepForUnsavedText();
    expect(isKeySet()).toBe(false);
  });

  it("connects again when the user has signed in again", async () => {
    const user = userWithSalt(await storeKey("password"));
    session.user = user;
    await setKey();
    session.user = null;
    await keepForUnsavedText();
    mocks.resetRpc.mockClear();
    session.user = user;
    await setKey();
    expect(mocks.resetRpc).toHaveBeenCalledOnce();
    expect(startAccount).toHaveBeenLastCalledWith("user");
    await setKey();
    expect(mocks.resetRpc).toHaveBeenCalledOnce();
  });
});

it("copes with a password change whose key a logout has removed", async () => {
  const [from, salt] = [newSalt(), newSalt()].map(base64);
  await keyring.saveChange({ userId: "user", from, salt });
  session.user = userWithSalt(new Uint8Array(Buffer.from(salt, "base64")));
  await setKey();
  expect(passwordIsAskedFor()).toBe(true);
  await createKey("password", { confirmedSalt: salt });
  expect(keyring.currentSalt()).toBe(salt);
  expect(await keyring.listChanges("user")).toHaveLength(1);
});

it("doesn't store a key once another account has taken over in another tab", async () => {
  const salt = newSalt();
  session.user = userWithSalt(salt);
  await setKey();
  vi.resetModules();
  const otherTab = await import("./keyring");
  await otherTab.setKeysOwner("another");
  await expect(
    createKey("password", { confirmedSalt: base64(salt) })
  ).rejects.toThrow();
  expect([...cryptoStore.items.keys()]).toEqual(["owner"]);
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

it("asks for a password that another tab says was changed, on a new connection", async () => {
  vi.resetModules();
  const tab = {
    crypto: await import("./crypto"),
    keyring: await import("./keyring"),
  };
  const salt = newSalt();
  await tab.keyring.saveKey(await cipher.deriveKey("password", salt), salt);
  session.user = userWithSalt(salt);
  await tab.crypto.setKey();
  expect(mocks.resetRpc).not.toHaveBeenCalled();

  mocks.refreshSession.mockImplementation(async () => {
    session.user = userWithSalt(newSalt());
    return true;
  });
  channel!.onmessage();
  await vi.waitFor(() => expect(passwordIsAskedFor()).toBe(true));
  // On the old one, the server refuses to help check the password.
  expect(mocks.resetRpc).toHaveBeenCalled();
});

describe("createKey, for an account with a key check", () => {
  let salt: Uint8Array;
  const deriveKey = (password: string) => cipher.deriveKey(password, salt);
  const sampleOf = async (password: string) => {
    const { ciphertext, iv } = await cipher.encrypt(
      "text",
      await deriveKey(password)
    );
    return { ciphertext: base64(new Uint8Array(ciphertext)), iv: base64(iv) };
  };
  /** Entries on the server, each written with one of the passwords. */
  async function writeOnServer(...passwords: string[]) {
    const bytes = (text: string) => Buffer.from(text, "base64").toJSON();
    const samples = await Promise.all(passwords.map(sampleOf));
    mocks.getTestJournals.mockResolvedValue(
      samples.map(({ ciphertext, iv }) => ({
        ciphertext: bytes(ciphertext),
        iv: bytes(iv),
      }))
    );
  }
  /** Entries that only this device has. */
  async function writeHere(...passwords: string[]) {
    mocks.account.findSamples.mockResolvedValue(
      await Promise.all(passwords.map(sampleOf))
    );
  }
  beforeEach(async () => {
    salt = newSalt();
    session.user = userWithSalt(salt);
    mocks.getTestJournals.mockResolvedValue([]);
    mocks.account.findSamples.mockResolvedValue([]);
    mocks.getKeyCheck.mockResolvedValue({
      salt: base64(salt),
      keyCheck: await createKeyCheck(await deriveKey("password")),
    });
  });

  it("refuses a wrong password though there are no entries", async () => {
    await expect(createKey("wrong")).rejects.toThrow("Decryption failed");
    expect(cryptoStore.items.size).toBe(0);
    expect(isKeySet()).toBe(false);

    await createKey("password");
    expect(keyring.currentSalt()).toBe(base64(salt));
  });

  it("looks at no entry if the check passes", async () => {
    await writeOnServer("mistyped");
    mocks.getTestJournals.mockRejectedValue(new Error("offline"));
    await createKey("password");
    expect(isKeySet()).toBe(true);
    expect(mocks.getTestJournals).not.toHaveBeenCalled();
    expect(mocks.account.findSamples).not.toHaveBeenCalled();
  });

  // From before there were checks, when an account without entries accepted any.
  describe("and a device that got a mistyped password before", () => {
    it("still opens with it if the server has an entry of its own", async () => {
      await writeOnServer("password", "mistyped");
      await createKey("mistyped");
      expect(keyring.currentSalt()).toBe(base64(salt));
      const { ciphertext, iv } = await sampleOf("mistyped");
      const entry = { ciphertext, iv, salt: base64(salt) };
      expect(await keyring.decryptEntry(entry)).toBe("text");
    });

    it("still opens with it if only this device has one", async () => {
      await writeOnServer("password");
      await writeHere("password", "mistyped");
      await createKey("mistyped");
      expect(isKeySet()).toBe(true);
      expect(mocks.account.findSamples).toHaveBeenCalledWith(base64(salt));
    });

    it("refuses it if it has written nothing", async () => {
      await writeOnServer("password");
      await writeHere("password");
      await expect(createKey("mistyped")).rejects.toThrow("Decryption failed");
      expect(cryptoStore.items.size).toBe(0);
    });

    it("refuses any other, also with entries of both", async () => {
      await writeOnServer("password", "mistyped");
      await writeHere("password", "mistyped");
      await expect(createKey("wrong")).rejects.toThrow("Decryption failed");
      expect(cryptoStore.items.size).toBe(0);
    });

    it.each([
      ["the server", mocks.getTestJournals],
      ["this device", mocks.account.findSamples],
    ])(
      "decides nothing if the entries on %s can't be loaded",
      async (_, load) => {
        load.mockRejectedValue(new Error("offline"));
        await expect(createKey("mistyped")).rejects.toThrow("offline");
        expect(cryptoStore.items.size).toBe(0);
      }
    );
  });

  it.each([
    [
      "can't be read",
      () => mocks.getKeyCheck.mockRejectedValue(new Error("offline")),
    ],
    [
      "is for a newer salt than the session's",
      async () => {
        const { keyCheck } = await mocks.getKeyCheck();
        mocks.getKeyCheck.mockResolvedValue({
          salt: base64(newSalt()),
          keyCheck,
        });
      },
    ],
  ])("decides nothing if the check %s", async (_, breakCheck) => {
    await writeOnServer("password");
    await breakCheck();
    for (const password of ["password", "wrong"]) {
      const error = await createKey(password).catch((error) => error);
      expect(error).toBeInstanceOf(Error);
      // The dialog would call the password incorrect.
      expect(error.message).not.toBe("Decryption failed");
    }
    expect(cryptoStore.items.size).toBe(0);
  });
});

describe("createKey, for a new account", () => {
  /** What the server has saved. */
  let saved: { salt: string; keyCheck: any } | null;
  /** Saves the first salt that comes, with its check, as the server does. */
  const save = async ({ salt, keyCheck }: any) => {
    if (saved) throw new Error("User already has salt.");
    saved = { salt: base64(salt.data), keyCheck };
    return "OK";
  };
  /** Another device creates a password first. */
  async function createElsewhere(password: string) {
    const salt = newSalt();
    const key = await cipher.deriveKey(password, salt);
    saved = { salt: base64(salt), keyCheck: await createKeyCheck(key) };
  }
  /** The server refuses to send entries on a connection from before the salt. */
  function refuseUntilReconnected() {
    mocks.getTestJournals.mockImplementation(async () => {
      if (!mocks.resetRpc.mock.calls.length)
        throw new ORPCError("UNAUTHORIZED");
      return [];
    });
  }
  beforeEach(() => {
    saved = null;
    session.user = { id: "user", salt: null };
    mocks.setSalt.mockImplementation(save);
    mocks.getKeyCheck.mockImplementation(async () => saved);
    mocks.refreshSession.mockImplementation(async () => {
      if (saved) {
        session.user = userWithSalt(
          new Uint8Array(Buffer.from(saved.salt, "base64"))
        );
      }
      return true;
    });
  });

  it("saves a check with the salt, which only its password passes", async () => {
    await createKey("password");
    expect(keyring.currentSalt()).toBe(saved!.salt);

    keyring.forgetKeys();
    cryptoStore.items.clear();
    await expect(createKey("wrong")).rejects.toThrow("Decryption failed");
    await createKey("password");
    expect(isKeySet()).toBe(true);
    expect(mocks.setSalt).toHaveBeenCalledOnce();
  });

  it("goes on with what the server saved if its answer is lost", async () => {
    mocks.setSalt.mockImplementation(async (input) => {
      await save(input);
      throw new Error("connection lost");
    });
    await createKey("password");
    expect(keyring.currentSalt()).toBe(saved!.salt);
  });

  it("asks for the password that another device has just created", async () => {
    await createElsewhere("theirs");
    refuseUntilReconnected();
    await expect(createKey("mine")).rejects.toThrow("Decryption failed");
    expect(cryptoStore.items.size).toBe(0);
    expect(isKeySet()).toBe(false);

    await createKey("theirs");
    expect(keyring.currentSalt()).toBe(saved!.salt);
  });

  // Such as because the user has looked at this tab again.
  it("asks for it too if the session has its salt by now", async () => {
    await createElsewhere("theirs");
    await mocks.refreshSession();
    refuseUntilReconnected();
    await expect(createKey("mine")).rejects.toThrow("Decryption failed");
    expect(mocks.setSalt).not.toHaveBeenCalled();
  });

  it("goes by the account that the new connection is for", async () => {
    await createElsewhere("theirs");
    await mocks.refreshSession();
    refuseUntilReconnected();
    mocks.resetRpc.mockImplementationOnce(async () => {
      await createElsewhere("another account's");
    });
    const error = await createKey("mine").catch((error) => error);
    expect(error.message).toBe("The salt has changed");
  });

  it("asks to confirm a password for the salt of an older app elsewhere", async () => {
    await createElsewhere("theirs");
    saved!.keyCheck = null;
    expect(await createKey("mine")).toBe(saved!.salt);
    expect(mocks.addKeyCheck).not.toHaveBeenCalled();
    expect(cryptoStore.items.size).toBe(0);
  });

  it("accepts the same password from both devices, with one salt", async () => {
    await createElsewhere("password");
    const { salt } = saved!;
    await createKey("password");
    expect(keyring.currentSalt()).toBe(salt);
  });

  it("stores nothing if the server hasn't saved it, or doesn't say", async () => {
    mocks.setSalt.mockRejectedValue(new Error("not saved"));
    await expect(createKey("password")).rejects.toThrow("not saved");

    mocks.refreshSession.mockResolvedValue(false);
    await expect(createKey("password")).rejects.toThrow("not saved");
    expect(cryptoStore.items.size).toBe(0);
  });

  it("uses no key of another account that has signed in meanwhile", async () => {
    mocks.setSalt.mockRejectedValue(new Error("refused"));
    mocks.refreshSession.mockImplementation(async () => {
      session.user = { ...userWithSalt(newSalt()), id: "another" };
      return true;
    });
    await expect(createKey("password")).rejects.toThrow("refused");
    expect(mocks.getKeyCheck).not.toHaveBeenCalled();
    expect(isKeySet()).toBe(false);
  });
});

// Accounts from before there were checks.
describe("createKey, without a key check", () => {
  let salt: Uint8Array;
  const sampleOf = async (password: string) => {
    const key = await cipher.deriveKey(password, salt);
    const { ciphertext, iv } = await cipher.encrypt("text", key);
    return { ciphertext: base64(new Uint8Array(ciphertext)), iv: base64(iv) };
  };
  const onServer = async (password: string) => {
    const { ciphertext, iv } = await sampleOf(password);
    const bytes = (text: string) => Buffer.from(text, "base64").toJSON();
    return { id: "id", ciphertext: bytes(ciphertext), iv: bytes(iv) };
  };
  beforeEach(() => {
    salt = newSalt();
    session.user = userWithSalt(salt);
    mocks.getTestJournals.mockResolvedValue([]);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("checks the password with this device's entries if the server has none", async () => {
    mocks.account.findSamples.mockResolvedValue([await sampleOf("password")]);
    await expect(createKey("wrong")).rejects.toThrow("Decryption failed");
    expect(cryptoStore.items.size).toBe(0);
    expect(mocks.account.findSamples).toHaveBeenCalledWith(base64(salt));
    await createKey("password");
    expect(isKeySet()).toBe(true);
  });

  it("accepts it if any entry decrypts, because others can be damaged", async () => {
    const damaged = { ...(await sampleOf("password")), iv: base64(newSalt()) };
    mocks.account.findSamples.mockResolvedValue([
      damaged,
      await sampleOf("password"),
    ]);
    mocks.getTestJournals.mockResolvedValue([await onServer("another")]);
    await createKey("password");
    expect(isKeySet()).toBe(true);
  });

  describe("or entries anywhere", () => {
    let keyCheck: any;
    beforeEach(() => {
      keyCheck = null;
      mocks.account.findSamples.mockResolvedValue([]);
      mocks.getKeyCheck.mockImplementation(async () => ({
        salt: base64(salt),
        keyCheck,
      }));
      mocks.addKeyCheck.mockImplementation(async (input) => {
        keyCheck ??= input.keyCheck;
        return { salt: base64(salt), keyCheck };
      });
    });
    const confirm = (password: string) =>
      createKey(password, { confirmedSalt: base64(salt) });

    it("stores nothing before the password is entered again", async () => {
      expect(await createKey("mistyped")).toBe(base64(salt));
      expect(cryptoStore.items.size).toBe(0);
      expect(isKeySet()).toBe(false);
      expect(keyCheck).toBeNull();
    });

    it("then stores its check before anything else, which refuses others", async () => {
      startAccount.mockImplementationOnce(async () => {
        const key = await cipher.deriveKey("password", salt);
        expect(await canDecrypt(key, keyCheck)).toBe(true);
      });
      expect(await confirm("password")).toBeNull();
      expect(startAccount).toHaveBeenCalledOnce();
      expect(isKeySet()).toBe(true);
      await expect(createKey("mistyped")).rejects.toThrow("Decryption failed");
    });

    it("goes by a check or an entry that came meanwhile", async () => {
      mocks.getTestJournals.mockResolvedValue([await onServer("password")]);
      await expect(confirm("mistyped")).rejects.toThrow("Decryption failed");
      mocks.getTestJournals.mockResolvedValue([]);
      const key = await cipher.deriveKey("password", salt);
      keyCheck = await createKeyCheck(key);
      await expect(confirm("mistyped")).rejects.toThrow("Decryption failed");
      expect(mocks.addKeyCheck).not.toHaveBeenCalled();
    });

    it("goes by another device's check that is stored first", async () => {
      const key = await cipher.deriveKey("password", salt);
      const first = await createKeyCheck(key);
      mocks.addKeyCheck.mockResolvedValue({
        salt: base64(salt),
        keyCheck: first,
      });
      await expect(confirm("mistyped")).rejects.toThrow("Decryption failed");
      expect(cryptoStore.items.size).toBe(0);
      expect(await confirm("password")).toBeNull();
    });

    it("opens nothing if the check can't be stored", async () => {
      mocks.addKeyCheck.mockRejectedValue(new Error("offline"));
      await expect(confirm("password")).rejects.toThrow("offline");
      expect(cryptoStore.items.size).toBe(0);
    });

    it("asks again if the password was confirmed for another salt", async () => {
      const confirmedSalt = base64(newSalt());
      expect(await createKey("password", { confirmedSalt })).toBe(base64(salt));
      expect(mocks.addKeyCheck).not.toHaveBeenCalled();
    });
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
    await otherTab.loadKeys();
    await otherTab.saveKey(key, salt);

    focus();
    await vi.waitFor(() => expect(startAccount).toHaveBeenCalledOnce());
    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(modal()).toMatchObject({ isVisible: false });
  });

  it("lets the user sign in again first if their session expires", async () => {
    session.user = null;
    hidePasswordPrompt();
    expect(modal()).toMatchObject({ isVisible: false });

    // Another dialog that is open by then stays.
    mocks.dispatch.mockClear();
    hidePasswordPrompt();
    expect(modal()).toBeUndefined();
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
  await keyring.addPendingKey(
    { salt: base64(salt), userId: "user", from: base64(oldSalt) },
    await cipher.deriveKey("new password", salt)
  );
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
