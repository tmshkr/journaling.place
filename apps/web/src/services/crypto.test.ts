import { beforeEach, describe, expect, it, vi } from "vitest";
import * as cipher from "./cipher";
import { isKeySet, setKey } from "./crypto";
import { journalIndex, sync } from "./journal";
import * as keyring from "./keyring";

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
    journalStore: createStore(),
    session: { user: null as any },
    refreshSession: vi.fn(),
    dispatch: vi.fn(),
    fetchQuery: vi.fn(),
    getJournals: vi.fn(),
  };
});

vi.mock("src/services/localForage", () => ({
  cryptoStore: mocks.cryptoStore,
  journalStore: mocks.journalStore,
}));
vi.mock("src/services/authClient", () => ({
  getSessionUser: () => mocks.session.user,
  refreshSession: mocks.refreshSession,
}));
vi.mock("src/services/rpc", () => ({
  rpc: { journal: { getJournals: mocks.getJournals } },
  resetRpc: vi.fn(),
}));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock("src/pages/_app", () => ({
  queryClient: { fetchQuery: mocks.fetchQuery, cancelQueries: vi.fn() },
}));
vi.mock("quill", () => ({ default: class {} }));

const { cryptoStore, journalStore, session } = mocks;

const newSalt = () => crypto.getRandomValues(new Uint8Array(16));
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const userWithSalt = (salt: Uint8Array) => ({
  salt: Buffer.from(salt).toJSON(),
});

/** Stores a password's key as the current one, as entering it does. */
async function storeKey(password: string) {
  const salt = newSalt();
  await keyring.saveKey(await cipher.deriveKey(password, salt), salt);
  return salt;
}

/** Caches an entry encrypted with the current key, and loads it. */
async function cacheEntry(text: string) {
  const { ciphertext, iv } = await cipher.encrypt(
    text,
    keyring.getCurrentKey()!.key
  );
  journalStore.items.set("entry", {
    id: "entry",
    status: "ACTIVE",
    prompt: null,
    ciphertext,
    iv,
  });
  journalStore.items.set("ts", 1000);
  await sync();
  expect(journalIndex.search(text)).toEqual(["entry"]);
}

const passwordIsAskedFor = () =>
  mocks.dispatch.mock.calls.some(
    ([{ payload }]) => payload?.name === "PasswordInput"
  );

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("document", { createElement: () => ({}) });
  mocks.getJournals.mockResolvedValue({ journals: [], ts: 2000 });
  mocks.refreshSession.mockResolvedValue(undefined);
  keyring.forgetKeys();
  cryptoStore.items.clear();
  await sync({ reset: true });
  journalStore.items.clear();
});

describe("setKey", () => {
  it("uses the stored key when the salt is the server's, writing nothing", async () => {
    const salt = await storeKey("password");
    await cacheEntry("kept");
    session.user = userWithSalt(salt);
    keyring.forgetKeys();
    cryptoStore.setItem.mockClear();

    await setKey();

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(cryptoStore.setItem).not.toHaveBeenCalled();
    expect(mocks.refreshSession).not.toHaveBeenCalled();
    expect(mocks.fetchQuery).toHaveBeenCalled();
    expect(journalStore.items.has("entry")).toBe(true);
  });

  it("refreshes a session that is older than the stored key", async () => {
    const oldSalt = await storeKey("old password");
    const salt = await storeKey("new password");
    await cacheEntry("kept");
    session.user = userWithSalt(oldSalt);
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(salt);
    });
    cryptoStore.setItem.mockClear();

    await setKey();

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(cryptoStore.setItem).not.toHaveBeenCalled();
    expect(journalStore.items.has("entry")).toBe(true);
  });

  it("adopts a kept key for the server's salt, and clears the cache", async () => {
    const serverSalt = await storeKey("server's password");
    await storeKey("password");
    await cacheEntry("stale");
    session.user = userWithSalt(serverSalt);

    await setKey();

    expect(mocks.refreshSession).toHaveBeenCalled();
    expect(keyring.currentSalt()).toBe(base64(serverSalt));
    expect(cryptoStore.items.get("salt")).toEqual(serverSalt);
    expect(journalStore.items).toEqual(new Map([["ts", 0]]));
    expect(journalIndex.search("stale")).toEqual([]);
    expect((await sync()).journalsById).toEqual({});
    expect(mocks.getJournals).toHaveBeenLastCalledWith({
      cursor: undefined,
      ts: 0,
    });
  });

  it("asks for the password when it has no key for the server's salt", async () => {
    await storeKey("password");
    const entry = await keyring.encryptEntry("written offline");
    await cacheEntry("another account's");
    session.user = userWithSalt(newSalt());

    await setKey();

    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    await expect(keyring.decryptEntry(entry)).resolves.toBe("written offline");
    expect(journalStore.items).toEqual(new Map([["ts", 0]]));
    expect(journalIndex.search("another")).toEqual([]);
  });

  // Encrypting with it would save entries that nothing could decrypt after a
  // logout, because the server never gets its salt.
  it("asks for a new password when the server has no salt for the stored key", async () => {
    await storeKey("another account's password");
    const entry = await keyring.encryptEntry("text");
    await cacheEntry("another account's");
    session.user = {};

    await setKey();

    expect(mocks.refreshSession).toHaveBeenCalled();
    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    expect(mocks.fetchQuery).not.toHaveBeenCalled();
    expect(journalStore.items).toEqual(new Map([["ts", 0]]));
    expect(journalIndex.search("another")).toEqual([]);
    await expect(keyring.decryptEntry(entry)).resolves.toBe("text");
  });

  it("uses the stored key when a refresh supplies its salt", async () => {
    const salt = await storeKey("password");
    await cacheEntry("kept");
    session.user = {};
    mocks.refreshSession.mockImplementation(async () => {
      session.user = userWithSalt(salt);
    });

    await setKey();

    expect(keyring.currentSalt()).toBe(base64(salt));
    expect(passwordIsAskedFor()).toBe(false);
    expect(journalStore.items.has("entry")).toBe(true);
  });

  it("asks a new account for a password, clearing nothing", async () => {
    journalStore.items.set("ts", 1000);
    session.user = {};

    await setKey();

    expect(passwordIsAskedFor()).toBe(true);
    expect(isKeySet()).toBe(false);
    expect(mocks.refreshSession).not.toHaveBeenCalled();
    expect(journalStore.items).toEqual(new Map([["ts", 1000]]));
  });
});
