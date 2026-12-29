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
    clear: async () => items.clear(),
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
        await keyring.addPreviousPassword({
        password: "old password",
        salt: sample.salt,
        samples: [sample],
      });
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
      keyring.addPreviousPassword({
        password: "old password",
        salt: sample.salt,
        samples: [sample],
      })
    ).resolves.toBe(true);

    expect(keyring.currentSalt()).toBe(current);
    expect(base64(items.get("salt") as Uint8Array)).toBe(current);
    await expect(keyring.decryptEntry(sample)).resolves.toBe("written offline");
  });

  it("refuses a wrong previous password", async () => {
    await usePassword("new password");
    const sample = await entryFromElsewhere("old password", "written offline");

    await expect(
      keyring.addPreviousPassword({
        password: "wrong password",
        salt: sample.salt,
        samples: [sample],
      })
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

  it("reads an entry with a key that another tab has added since", async () => {
    await usePassword("old password");
    vi.resetModules();
    const otherTab = await import("./keyring");
    const salt = newSalt();
    await otherTab.saveKey(await deriveKey("new password", salt), salt);
    const entry = await otherTab.encryptEntry("from the other tab");

    await expect(keyring.decryptEntry(entry)).resolves.toBe(
      "from the other tab"
    );
    // So that the tab still notices that the current key is another one now.
    expect(keyring.hasKeyFor(entry.salt)).toBe(false);

    keyring.forgetKeys();
    await expect(keyring.decryptEntry(entry)).rejects.toBeInstanceOf(
      keyring.UnknownKeyError
    );
  });

  it("doesn't adopt a key if something newer has decided meanwhile", async () => {
    const earlier = await usePassword("earlier password");
    const salt = await usePassword("password");
    let isOvertaken = false;
    meanwhile.afterRead = (name) => {
      if (name === `keyring:${earlier}`) isOvertaken = true;
    };

    await expect(
      keyring.adoptKeyFor(earlier, { isOvertaken: () => isOvertaken })
    ).resolves.toBe(false);

    expect(keyring.currentSalt()).toBe(salt);
    expect(base64(items.get("salt") as Uint8Array)).toBe(salt);
  });

  describe("the key of a password change that isn't confirmed", () => {
    let current: string;
    let salt: string;
    beforeEach(async () => {
      current = await usePassword("password");
      const bytes = newSalt();
      salt = base64(bytes);
      const key = await deriveKey("new password", bytes);
      vi.resetModules();
      const otherTab = await import("./keyring");
      await otherTab.addPendingKey({ salt, userId: "user", from: current }, key);
    });

    it("isn't dropped, or taken for one that this tab knows", async () => {
      await keyring.dropUnusedKeys(new Set());
      await keyring.loadKeys();
      expect(items.has(`keyring:${salt}`)).toBe(true);
      expect(keyring.hasKeyFor(salt)).toBe(false);
    });

    it("stays, also once it's adopted, until the change is removed", async () => {
      await expect(keyring.adoptKeyFor(salt)).resolves.toBe(true);
      expect(keyring.currentSalt()).toBe(salt);
      await keyring.dropUnusedKeys(new Set());
      expect(items.has(`keyring:${current}`)).toBe(false);

      await usePassword("later password");
      await keyring.dropUnusedKeys(new Set());
      expect(items.has(`keyring:${salt}`)).toBe(true);
      await keyring.removeChange(salt);
      await keyring.dropUnusedKeys(new Set());
      expect(items.has(`keyring:${salt}`)).toBe(false);
    });

    it("is listed for the user who asked for the change", async () => {
      const change = { salt, userId: "user", from: current };
      expect(await keyring.listChanges("user")).toEqual([change]);
      expect(await keyring.listChanges("another")).toEqual([]);
    });

    it("can be discarded, and the change isn't stored again once removed", async () => {
      await keyring.discardKey(salt);
      expect(items.has(`keyring:${salt}`)).toBe(false);
      await keyring.removeChange(salt);
      await keyring.updateChange(salt, { dismissed: "unknown" });
      expect(await keyring.listChanges("user")).toEqual([]);
    });
  });

  describe("a key that was dropped while something was encrypted with it", () => {
    it("is stored again by the tab that used it", async () => {
      const salt = await usePassword("old password");
      vi.resetModules();
      const otherTab = await import("./keyring");
      const bytes = newSalt();
      await otherTab.saveKey(await deriveKey("new password", bytes), bytes);
      await otherTab.dropUnusedKeys(new Set());
      expect(items.has(`keyring:${salt}`)).toBe(false);

      const entry = await keyring.encryptEntry("with the old key");
      await keyring.keepKeyStored(entry.salt);

      await expect(otherTab.decryptEntry(entry)).resolves.toBe(
        "with the old key"
      );
    });

    it("isn't stored again after a logout in another tab", async () => {
      const salt = await usePassword("password");
      items.clear();
      await keyring.keepKeyStored(salt);
      expect(items.size).toBe(0);
    });

    it("isn't stored among another account's, by a tab that still has it", async () => {
      await keyring.setKeysOwner("a");
      const salt = await usePassword("password");
      const entry = await keyring.encryptEntry("a's text");
      vi.resetModules();
      const otherTab = await import("./keyring");
      await otherTab.removeKeysExcept(new Set());
      await otherTab.setKeysOwner("b");
      const bytes = newSalt();
      await otherTab.saveKey(await deriveKey("b's password", bytes), bytes);
      const stored = [...items.keys()];

      await keyring.keepKeyStored(salt);
      await expect(usePassword("another password")).rejects.toThrow();
      const change = { userId: "a", from: salt, salt: base64(newSalt()) };
      const key = await deriveKey("new password", newSalt());
      await expect(keyring.addPendingKey(change, key)).rejects.toThrow();
      const keyNames = () =>
        [...items.keys()].filter((name) => !name.startsWith("change:"));
      expect(keyNames()).toEqual(stored);
      expect(await keyring.getStoredSalt()).toBe(base64(bytes));
      // The tab can still read what it has.
      await expect(keyring.decryptEntry(entry)).resolves.toBe("a's text");
    });

    it("can be put back by the tab that dropped it", async () => {
      const [unused, used] = [
        await usePassword("first"),
        await usePassword("second"),
      ];
      await usePassword("third");
      const dropped = await keyring.dropUnusedKeys(new Set());
      expect([...dropped.keys()].sort()).toEqual([unused, used].sort());

      await keyring.restoreKeys(dropped, new Set([used]));

      expect(items.has(`keyring:${used}`)).toBe(true);
      expect(items.has(`keyring:${unused}`)).toBe(false);
    });
  });

  it("stores only non-extractable keys", async () => {
    await usePassword("old password");
    await usePassword("new password");
    const sample = await entryFromElsewhere("previous password", "text");
    await keyring.addPreviousPassword({
      password: "previous password",
      salt: sample.salt,
      samples: [sample],
    });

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

describe("removeAllKeys", () => {
  const change = (userId: string, salt: string) => ({
    userId,
    from: "old",
    salt,
  });

  it("keeps only what others have to be told of a password change", async () => {
    await keyring.setKeysOwner("me");
    await usePassword("password");
    await keyring.addPendingKey(
      change("me", "mine"),
      await deriveKey("new password", newSalt())
    );
    await keyring.saveChange(change("another", "unknown"));
    await keyring.saveChange({
      ...change("another", "refused"),
      refusal: { reason: "Too large" },
    });
    await keyring.saveChange({
      ...change("another", "confirmed"),
      isConfirmed: true,
    });
    await keyring.removeAllKeys({ userId: "me" });
    expect([...items.keys()]).toEqual(["change:unknown"]);
    // What another tab would need to put a key back.
    expect(await keyring.getStoredSalt()).toBeNull();
  });

  it("removes everything if the changes can't be read", async () => {
    await keyring.saveChange(change("another", "unknown"));
    vi.spyOn(items, "get").mockImplementationOnce(() => {
      throw new Error("damaged");
    });
    await keyring.removeAllKeys({ userId: "me" });
    expect(items.size).toBe(0);
  });
});
