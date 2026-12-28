import { beforeEach, describe, expect, it, vi } from "vitest";
import { deriveKey } from "./cipher";
import * as keyring from "./keyring";

// Outlives vi.resetModules, as IndexedDB outlives a tab.
const items = vi.hoisted(() => new Map<string, unknown>());
/** What another tab does while this one is using the store. */
const meanwhile = vi.hoisted(() => ({
  afterRead: null as null | ((name: string) => unknown),
  afterList: null as null | (() => unknown),
}));

vi.mock("./localForage", () => ({
  cryptoStore: {
    getItem: async (name: string) => {
      const value = items.get(name) ?? null;
      await meanwhile.afterRead?.(name);
      return value;
    },
    setItem: async (name: string, value: unknown) => {
      items.set(name, value);
      return value;
    },
    removeItem: async (name: string) => void items.delete(name),
    keys: async () => {
      await meanwhile.afterList?.();
      return [...items.keys()];
    },
  },
}));

const newSalt = () => crypto.getRandomValues(new Uint8Array(16));
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** Makes the key for a password current, as entering or changing it does. */
async function usePassword(password: string, salt = newSalt()) {
  await keyring.saveKey(await deriveKey(password, salt), salt);
  return base64(salt);
}

/** What another device sends: an entry and the salt of its key. */
async function entryFromElsewhere(password: string, text: string) {
  const salt = newSalt();
  const key = await deriveKey(password, salt);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(text)
  );
  return {
    ciphertext: base64(new Uint8Array(ciphertext)),
    iv: base64(iv),
    salt: base64(salt),
  };
}

beforeEach(() => {
  items.clear();
  meanwhile.afterRead = null;
  meanwhile.afterList = null;
  keyring.forgetKeys();
});

describe("keyring", () => {
  it("reads an entry from before and after a password change", async () => {
    await usePassword("old password");
    const before = await keyring.encryptEntry("before");

    const changedTo = await usePassword("new password");
    const after = await keyring.encryptEntry("after");

    expect(keyring.currentSalt()).toBe(changedTo);
    expect(after.salt).toBe(changedTo);
    expect(before.salt).not.toBe(changedTo);
    await expect(keyring.decryptEntry(before)).resolves.toBe("before");
    await expect(keyring.decryptEntry(after)).resolves.toBe("after");
  });

  it("keeps the contentId when re-encrypting, and gives a new edit a new one", async () => {
    await usePassword("old password");
    const entry = await keyring.encryptEntry("text");
    const edit = await keyring.encryptEntry("text");
    expect(edit.contentId).not.toBe(entry.contentId);

    const salt = await usePassword("new password");
    const reencrypted = await keyring.reencryptEntry(entry);

    expect(reencrypted).not.toHaveProperty("contentId");
    expect({ ...entry, ...reencrypted }.contentId).toBe(entry.contentId);
    expect(reencrypted.salt).toBe(salt);
    expect(reencrypted.iv).not.toBe(entry.iv);
    await expect(keyring.decryptEntry(reencrypted)).resolves.toBe("text");
  });

  it("leaves an entry that already has the current salt as it is", async () => {
    await usePassword("password");
    const entry = await keyring.encryptEntry("text");

    await expect(keyring.reencryptEntry(entry)).resolves.toBe(entry);
  });

  it("starts with the key and salt that today's version stored", async () => {
    const salt = newSalt();
    items.set("key", await deriveKey("password", salt));
    items.set("salt", salt);

    await keyring.loadKeys();

    // Choosing the current key is left to the caller.
    expect(keyring.currentSalt()).toBeNull();
    expect(keyring.hasKeyFor(base64(salt))).toBe(true);
    expect(items.get(`keyring:${base64(salt)}`)).toBe(items.get("key"));
    await expect(keyring.adoptKeyFor(base64(salt))).resolves.toBe(true);
    const entry = await keyring.encryptEntry("text");
    await expect(keyring.decryptEntry(entry)).resolves.toBe("text");
  });

  it("goes on writing the key and salt that today's version reads", async () => {
    const salt = newSalt();
    await usePassword("password", salt);

    expect(items.get("salt")).toEqual(salt);
    expect(items.get("key")).toBe(items.get(`keyring:${base64(salt)}`));
  });

  it("keeps an older version's key before writing over it", async () => {
    const salt = newSalt();
    items.set("key", await deriveKey("old password", salt));
    items.set("salt", salt);

    await usePassword("new password");

    expect(items.has(`keyring:${base64(salt)}`)).toBe(true);
  });

  // Another tab may be between writing `key` and writing `salt`.
  it("doesn't replace a stored key with a mismatched key and salt", async () => {
    const salt = await usePassword("password");
    const stored = items.get(`keyring:${salt}`);
    items.set("key", await deriveKey("another password", newSalt()));

    await keyring.loadKeys();

    expect(items.get(`keyring:${salt}`)).toBe(stored);
  });

  // An older version writes `key` and then `salt`, so this pair would be the
  // old key with the new salt.
  it("doesn't import a key and salt written while it reads them", async () => {
    items.set("key", await deriveKey("old password", newSalt()));
    items.set("salt", newSalt());
    const changedTo = newSalt();
    const changedKey = await deriveKey("new password", changedTo);
    meanwhile.afterRead = (name) => {
      if (name !== "key") return;
      meanwhile.afterRead = null;
      items.set("key", changedKey);
      items.set("salt", changedTo);
    };

    await keyring.loadKeys();

    expect(items.has(`keyring:${base64(changedTo)}`)).toBe(false);
  });

  // Read between an older version's two writes, the pair is the new key with
  // the old salt, which nothing can tell from a right one.
  it.each(["saveKey", "addPreviousPassword"])(
    "lets %s replace a key imported under the wrong salt",
    async (how) => {
      const sample = await entryFromElsewhere("old password", "text");
      const salt = new Uint8Array(Buffer.from(sample.salt, "base64"));
      items.set("key", await deriveKey("new password", newSalt()));
      items.set("salt", salt);
      await keyring.loadKeys();
      await expect(keyring.decryptEntry(sample)).rejects.toThrow();

      if (how === "saveKey") await usePassword("old password", salt);
      else {
        await keyring.addPreviousPassword("old password", sample.salt, sample);
      }

      await expect(keyring.decryptEntry(sample)).resolves.toBe("text");
    }
  );

  it("writes nothing when adopting the key that is already stored", async () => {
    const salt = await usePassword("password");
    const before = items.get("salt");
    keyring.unsetCurrentKey();

    await expect(keyring.adoptKeyFor(salt)).resolves.toBe(true);

    expect(items.get("salt")).toBe(before);
    expect(keyring.currentSalt()).toBe(salt);
  });

  it("adopts a key that another tab stored", async () => {
    await usePassword("old password");
    vi.resetModules();
    const otherTab = await import("./keyring");
    const salt = newSalt();
    await otherTab.saveKey(await deriveKey("new password", salt), salt);
    const entry = await otherTab.encryptEntry("from the other tab");

    await expect(keyring.adoptKeyFor(entry.salt)).resolves.toBe(true);

    expect(keyring.currentSalt()).toBe(entry.salt);
    await expect(keyring.decryptEntry(entry)).resolves.toBe(
      "from the other tab"
    );
  });

  it("can't adopt a key that isn't stored", async () => {
    const salt = await usePassword("password");

    await expect(keyring.adoptKeyFor(base64(newSalt()))).resolves.toBe(false);
    expect(keyring.currentSalt()).toBe(salt);
  });

  it("keeps the earlier keys when no key is current", async () => {
    await usePassword("password");
    const entry = await keyring.encryptEntry("text");

    keyring.unsetCurrentKey();

    expect(keyring.currentSalt()).toBeNull();
    await expect(keyring.encryptEntry("text")).rejects.toThrow("No key");
    await expect(keyring.decryptEntry(entry)).resolves.toBe("text");
  });

  it("tells a missing key apart from a failed decryption", async () => {
    await usePassword("password");
    const entry = await keyring.encryptEntry("text");

    await expect(
      keyring.decryptEntry({ ...entry, salt: base64(newSalt()) })
    ).rejects.toBeInstanceOf(keyring.UnknownKeyError);
    const failure = await keyring
      .decryptEntry({ ...entry, iv: base64(new Uint8Array(12)) })
      .catch((err) => err);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(keyring.UnknownKeyError);
  });

  it("adds a previous password's key without making it current", async () => {
    const current = await usePassword("new password");
    const sample = await entryFromElsewhere("old password", "written offline");

    await expect(
      keyring.addPreviousPassword("old password", sample.salt, sample)
    ).resolves.toBe(true);

    expect(keyring.currentSalt()).toBe(current);
    expect(base64(items.get("salt") as Uint8Array)).toBe(current);
    await expect(keyring.decryptEntry(sample)).resolves.toBe("written offline");
  });

  it("refuses a wrong previous password", async () => {
    await usePassword("new password");
    const sample = await entryFromElsewhere("old password", "written offline");

    await expect(
      keyring.addPreviousPassword("wrong password", sample.salt, sample)
    ).resolves.toBe(false);

    expect(keyring.hasKeyFor(sample.salt)).toBe(false);
    expect(items.has(`keyring:${sample.salt}`)).toBe(false);
  });

  it("drops the keys that nothing uses, but never the current one", async () => {
    const unused = await usePassword("first");
    const used = await usePassword("second");
    const current = await usePassword("third");

    await keyring.dropUnusedKeys(new Set([used]));

    expect(keyring.hasKeyFor(unused)).toBe(false);
    expect(items.has(`keyring:${unused}`)).toBe(false);
    expect(keyring.hasKeyFor(used)).toBe(true);
    expect(keyring.hasKeyFor(current)).toBe(true);
    expect(items.has(`keyring:${current}`)).toBe(true);
  });

  it("doesn't drop a key that another tab has made current", async () => {
    await usePassword("old password");
    vi.resetModules();
    const otherTab = await import("./keyring");
    const salt = newSalt();
    await otherTab.saveKey(await deriveKey("new password", salt), salt);

    await keyring.dropUnusedKeys(new Set());

    expect(items.has(`keyring:${base64(salt)}`)).toBe(true);
  });

  it("doesn't drop a key that another tab is adding", async () => {
    await usePassword("old password");
    vi.resetModules();
    const otherTab = await import("./keyring");
    const salt = newSalt();
    const key = await deriveKey("new password", salt);
    meanwhile.afterList = async () => {
      meanwhile.afterList = null;
      await otherTab.saveKey(key, salt);
    };

    await keyring.dropUnusedKeys(new Set());

    expect(items.has(`keyring:${base64(salt)}`)).toBe(true);
  });

  it("stores only non-extractable keys", async () => {
    await usePassword("old password");
    await usePassword("new password");
    const sample = await entryFromElsewhere("previous password", "text");
    await keyring.addPreviousPassword("previous password", sample.salt, sample);

    const keys = [...items.values()].filter((item) => item instanceof CryptoKey);

    // Three in the keyring, and the current one again as `key`.
    expect(keys).toHaveLength(4);
    expect(keys.map((key) => (key as CryptoKey).extractable)).not.toContain(true);
  });

  it("round-trips an entry of several megabytes in padded base64", async () => {
    await usePassword("password");
    const text = "a long entry ".repeat(500_000);

    const entry = await keyring.encryptEntry(text);

    expect(entry.ciphertext.length % 4).toBe(0);
    expect(entry.ciphertext).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    await expect(keyring.decryptEntry(entry)).resolves.toBe(text);
  });
});
