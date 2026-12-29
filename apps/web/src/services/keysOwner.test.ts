import { beforeEach, describe, expect, it, vi } from "vitest";
import * as keyring from "./keyring";
import {
  isLastTextLeft,
  OtherAccountTextError,
  TabBusyError,
  takeOverKeys,
} from "./keysOwner";
import { cryptoItems } from "./sync/memoryStorage";

const mocks = vi.hoisted(() => {
  /** What was done, in this order. */
  const done: string[] = [];
  return {
    done,
    hasLocks: true,
    /** The tabs, this one included, with text of an account. */
    tabsWithUnsavedText: vi.fn(
      async (_userId?: string): Promise<string[] | null> => []
    ),
    /** This tab has text of an account. */
    hasUnsavedOf: vi.fn((_userId: string) => false),
    saveInOtherTabs: vi.fn(async (_userId?: string) => {
      done.push("save");
      return { tabs: ["other"], unsavedIds: [] as string[], isComplete: true };
    }),
    closeOtherTabs: vi.fn(async (..._args: any[]) => {
      done.push("close");
      return true;
    }),
    runLogout: vi.fn(async (task: () => Promise<void>) => {
      await task();
      return true;
    }),
    findSamples: vi.fn(async (_salt: string): Promise<unknown[]> => []),
  };
});
vi.mock("src/services/localForage", async () => import("./sync/memoryStorage"));
vi.mock("src/services/logoutTabs", () => mocks);
vi.mock("src/services/locks", () => ({
  hasLocks: () => mocks.hasLocks,
  tabsWithUnsavedText: mocks.tabsWithUnsavedText,
}));
vi.mock("src/services/unsaved", () => mocks);
vi.mock("src/services/sync/account", () => mocks);

const newSalt = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
const bytes = (salt: string) => new Uint8Array(Buffer.from(salt, "base64"));

/** Stores a key of the account whose keys these are now, or of nobody's. */
async function storeKey() {
  const salt = newSalt();
  await keyring.saveKey({ name: salt } as unknown as CryptoKey, bytes(salt));
  return salt;
}
const names = () => [...cryptoItems.keys()].sort();
const change = (userId: string) => ({
  userId,
  from: newSalt(),
  salt: newSalt(),
});

let serverSalt: string;
const takeOver = () => takeOverKeys({ userId: "b", serverSalt });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.done.length = 0;
  mocks.hasLocks = true;
  cryptoItems.clear();
  keyring.forgetKeys();
  serverSalt = newSalt();
});

describe("when another account signs in", () => {
  beforeEach(async () => {
    await keyring.setKeysOwner("a");
    await storeKey();
    await storeKey();
  });

  it("removes the last one's keys, once every tab has stored its text and closed", async () => {
    const before = names();
    mocks.closeOtherTabs.mockImplementationOnce(async () => {
      expect(names()).toEqual(before);
      mocks.done.push("close");
      return true;
    });
    await takeOver();
    expect(mocks.done).toEqual(["save", "close"]);
    expect(mocks.saveInOtherTabs).toHaveBeenCalledWith("a");
    expect(mocks.closeOtherTabs).toHaveBeenCalledWith(["other"], {
      exceptUserId: "b",
    });
    expect(names()).toEqual(["owner"]);
    expect(await keyring.getKeysOwner()).toBe("b");
  });

  it("keeps what is stored about its password changes, which has no key", async () => {
    const theirs = change("a");
    await keyring.addPendingKey(theirs, {} as CryptoKey);
    await takeOver();
    expect(names()).toEqual([`change:${theirs.salt}`, "owner"]);
    expect(await keyring.listChanges("a")).toEqual([theirs]);
  });

  it.each([
    [
      "with locks",
      true,
      () => mocks.tabsWithUnsavedText.mockResolvedValueOnce(["other"]),
    ],
    [
      "without locks, because this tab has it",
      false,
      () => mocks.hasUnsavedOf.mockImplementationOnce((id) => id === "a"),
    ],
    [
      "without locks, because a tab says so",
      false,
      () =>
        mocks.saveInOtherTabs.mockResolvedValueOnce({
          tabs: ["other"],
          unsavedIds: ["entry"],
          isComplete: true,
        }),
    ],
    [
      "without locks, because a tab is silent",
      false,
      () =>
        mocks.saveInOtherTabs.mockResolvedValueOnce({
          tabs: ["other"],
          unsavedIds: [],
          isComplete: false,
        }),
    ],
  ])(
    "changes nothing while text can't be stored, %s",
    async (_, hasLocks, happen) => {
      mocks.hasLocks = hasLocks;
      happen();
      const before = names();
      await expect(takeOver()).rejects.toBeInstanceOf(OtherAccountTextError);
      expect(mocks.closeOtherTabs).not.toHaveBeenCalled();
      expect(names()).toEqual(before);
      expect(await keyring.getKeysOwner()).toBe("a");
      await takeOver();
      expect(names()).toEqual(["owner"]);
    }
  );

  it("doesn't take text of its own account for the last one's", async () => {
    mocks.saveInOtherTabs.mockResolvedValueOnce({
      tabs: ["other"],
      unsavedIds: ["its own"],
      isComplete: true,
    });
    await takeOver();
    expect(mocks.tabsWithUnsavedText).toHaveBeenCalledWith("a");
    expect(names()).toEqual(["owner"]);
  });

  it("waits if a logout is under way in another tab", async () => {
    mocks.runLogout.mockResolvedValueOnce(false);
    const before = names();
    await expect(takeOver()).rejects.toBeInstanceOf(TabBusyError);
    expect(names()).toEqual(before);
  });

  it("does nothing if another tab has done it meanwhile", async () => {
    mocks.runLogout.mockImplementationOnce(async (task) => {
      await keyring.removeKeysExcept(new Set());
      await keyring.setKeysOwner("b");
      serverSalt = await storeKey();
      await task();
      return true;
    });
    await takeOver();
    expect(mocks.done).toEqual([]);
    expect(names()).toEqual(["key", `keyring:${serverSalt}`, "owner", "salt"]);
  });

  it("starts again if it was interrupted while removing them", async () => {
    vi.spyOn(cryptoItems, "delete").mockImplementationOnce(() => {
      throw new Error("closed");
    });
    await expect(takeOver()).rejects.toThrow("closed");
    expect(await keyring.getKeysOwner()).toBe("a");
    await takeOver();
    expect(names()).toEqual(["owner"]);
  });
});

it("tells from the locks alone whether text of the last account is left", async () => {
  await keyring.setKeysOwner("a");
  mocks.tabsWithUnsavedText.mockImplementation(async (id) => [`tab of ${id}`]);
  await expect(isLastTextLeft("b")).resolves.toBe(true);
  // Another tab has taken over, and the text is the new account's own.
  await keyring.setKeysOwner("b");
  await expect(isLastTextLeft("b")).resolves.toBe(false);

  await keyring.setKeysOwner("a");
  mocks.tabsWithUnsavedText.mockResolvedValue([]);
  await expect(isLastTextLeft("b")).resolves.toBe(false);
  // Without locks, only a full try can tell.
  mocks.tabsWithUnsavedText.mockResolvedValue(null);
  await expect(isLastTextLeft("b")).resolves.toBe(false);
  expect(mocks.done).toEqual([]);
  mocks.tabsWithUnsavedText.mockResolvedValue([]);
});

it("keeps the keys of the same account, whatever the server's salt is", async () => {
  await keyring.setKeysOwner("b");
  await storeKey();
  await storeKey();
  const before = names();
  await takeOver();
  expect(names()).toEqual(before);
  expect(mocks.done).toEqual([]);
});

it("bothers no tab when there are no keys", async () => {
  await takeOver();
  expect(await keyring.getKeysOwner()).toBe("b");
  expect(mocks.done).toEqual([]);
});

// An older version of the app didn't note whose they are.
describe("keys that nobody is noted for", () => {
  it("are kept if the server or the account's own entries need them", async () => {
    const earlier = await storeKey();
    serverSalt = await storeKey();
    mocks.findSamples.mockImplementation(async (salt) =>
      salt === earlier ? [{}] : []
    );
    const before = names();
    await takeOver();
    expect(names()).toEqual([...before, "owner"].sort());
    expect(mocks.done).toEqual([]);
  });

  it("are kept if a password change of the account may still need them", async () => {
    serverSalt = await storeKey();
    await keyring.addPendingKey(
      { userId: "b", from: serverSalt, salt: newSalt() },
      {} as CryptoKey
    );
    const before = names();
    await takeOver();
    expect(names()).toEqual([...before, "owner"].sort());
  });

  it("can be used though it can't be noted, such as when storage is full", async () => {
    serverSalt = await storeKey();
    const before = names();
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    vi.spyOn(cryptoItems, "set").mockImplementationOnce(() => {
      throw new Error("QuotaExceededError");
    });
    await takeOver();
    expect(names()).toEqual(before);
    await expect(keyring.isKeyStored(serverSalt)).resolves.toBe(true);
  });

  it("are removed otherwise", async () => {
    const unknown = await storeKey();
    serverSalt = await storeKey();
    mocks.findSamples.mockResolvedValue([]);
    await takeOver();
    expect(mocks.findSamples).toHaveBeenCalledWith(unknown);
    expect(names()).toEqual(["key", `keyring:${serverSalt}`, "owner", "salt"]);
  });

  it("stay while any tab has text, because no lock can be known to be theirs", async () => {
    await storeKey();
    mocks.saveInOtherTabs.mockResolvedValueOnce({
      tabs: ["other"],
      unsavedIds: ["entry"],
      isComplete: true,
    });
    const before = names();
    await expect(takeOver()).rejects.toBeInstanceOf(OtherAccountTextError);
    expect(names()).toEqual(before);
  });

  it("stay if the account's entries can't be read", async () => {
    await storeKey();
    mocks.findSamples.mockRejectedValueOnce(new Error("no database"));
    const before = names();
    await expect(takeOver()).rejects.toThrow("no database");
    expect(names()).toEqual(before);
  });
});
