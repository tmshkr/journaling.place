import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyEntries,
  clearJournals,
  getJournalCache,
  getUndecryptableJournals,
  journalIndex,
  markLoaded,
  retryDecryption,
} from "./journal";
import * as keyring from "./keyring";
import type { LocalEntry } from "./sync/database";
import { cryptoItems } from "./sync/memoryStorage";
import { gate, makeCurrent, newKey } from "./sync/testKeys";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  setQueryData: vi.fn(),
  quillFailures: 0,
  /** Called when loading Quill fails. */
  onQuillFailure: () => {},
}));
vi.mock("./localForage", () => import("./sync/memoryStorage"));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock("src/pages/_app", () => ({
  queryClient: { setQueryData: mocks.setQueryData },
}));
vi.mock("quill", () => ({
  default: class {
    private text = "";
    constructor() {
      if (mocks.quillFailures > 0) {
        mocks.quillFailures--;
        mocks.onQuillFailure();
        throw new Error("Loading chunk 762 failed");
      }
    }
    setContents(ops: { insert: string }[]) {
      this.text = ops.map(({ insert }) => insert).join("");
    }
    getText() {
      return this.text;
    }
  },
}));

const prompt = { id: "prompt", text: "What made you laugh?" };

async function entry(
  id: string,
  text: string,
  fields: Partial<LocalEntry> = {}
): Promise<LocalEntry> {
  const now = new Date().toISOString();
  return {
    ...(await keyring.encryptEntry(JSON.stringify([{ insert: text }]))),
    id,
    status: "ACTIVE",
    prompt: null,
    version: 1,
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
    dirty: false,
    ...fields,
  };
}

const cached = () => getJournalCache().journalsById;
const answers = () => [...(getJournalCache().journalsByPromptId.prompt ?? [])];
const openModals = () =>
  mocks.dispatch.mock.calls.map(([{ payload }]) => payload.name);

/** Applies entries, and waits until they are published. */
async function apply(...entries: Parameters<typeof applyEntries>[0]) {
  mocks.setQueryData.mockClear();
  applyEntries(entries);
  await vi.waitFor(() => expect(mocks.setQueryData).toHaveBeenCalled());
}

beforeEach(async () => {
  vi.stubGlobal("document", { createElement: () => ({}) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  clearJournals();
  cryptoItems.clear();
  keyring.forgetKeys();
  await makeCurrent(await newKey("password"));
  mocks.dispatch.mockClear();
});

describe("the journal cache", () => {
  it("updates the search index and prompt filter when an entry changes, moves to the trash or is deleted", async () => {
    const written = await entry("a", "a walk by the river", { prompt });
    await apply(written);
    expect(cached().a.plaintext).toBe("a walk by the river");
    expect(journalIndex.search("river")).toEqual(["a"]);
    expect(journalIndex.search("laugh")).toEqual(["a"]);
    expect(answers()).toEqual(["a"]);

    const changed = await entry("a", "a walk in the hills", { prompt });
    await apply(changed);
    expect(journalIndex.search("river")).toEqual([]);
    expect(journalIndex.search("hills")).toEqual(["a"]);

    await apply({ ...changed, status: "TRASHED" });
    expect(cached().a.status).toBe("TRASHED");
    expect(journalIndex.search("hills")).toEqual([]);
    expect(answers()).toEqual([]);

    await apply(changed);
    expect(answers()).toEqual(["a"]);

    const noText = { ciphertext: null, iv: null, prompt: null };
    await apply({ ...changed, ...noText, status: "DELETED" });
    expect(cached()).toEqual({});
    expect(journalIndex.search("hills")).toEqual([]);
    expect(answers()).toEqual([]);
  });

  it("removes an entry whose row is removed", async () => {
    const written = await entry("a", "text");
    await apply(written);
    await apply({ ...written, _deleted: true });
    expect(cached()).toEqual({});
  });

  it("publishes a new object for each change", async () => {
    await apply(await entry("a", "text"));
    const before = getJournalCache();
    await apply(await entry("b", "text"));
    expect(getJournalCache()).not.toBe(before);
    expect(Object.keys(before.journalsById)).toEqual(["a"]);
  });

  it("isn't loaded before the entries that came first are in it", async () => {
    const entries = [await entry("a", "one"), await entry("b", "two")];
    applyEntries(entries);
    markLoaded();
    expect(getJournalCache().loaded).toBe(false);
    await vi.waitFor(() => expect(getJournalCache().loaded).toBe(true));
    expect(Object.keys(cached())).toEqual(["a", "b"]);
  });

  it("ignores a change that arrives after the account is closed", async () => {
    const decrypting = gate();
    const decryptEntry = keyring.decryptEntry;
    vi.spyOn(keyring, "decryptEntry").mockImplementationOnce(async (e) => {
      await decrypting.wait();
      return decryptEntry(e);
    });
    applyEntries([await entry("a", "secret")]);
    await decrypting.reached;

    clearJournals();
    decrypting.open();
    await apply(await entry("b", "other"));

    expect(Object.keys(cached())).toEqual(["b"]);
    expect(journalIndex.search("secret")).toEqual([]);
  });
});

describe("when Quill can't be loaded", () => {
  it("tries again instead of taking the entries for undecryptable", async () => {
    vi.resetModules();
    // With modules of their own, because the cache keeps Quill once it's there.
    const journal = await import("./journal");
    const freshKeyring = await import("./keyring");
    await freshKeyring.loadKeys();
    await freshKeyring.adoptKeyFor((await freshKeyring.getStoredSalt())!);
    mocks.quillFailures = 2;

    journal.applyEntries([await entry("a", "a walk")]);
    journal.markLoaded();
    await vi.waitFor(
      () => expect(journal.getJournalCache().loaded).toBe(true),
      { timeout: 5000 }
    );

    expect(mocks.quillFailures).toBe(0);
    expect(journal.getJournalCache().journalsById.a.plaintext).toBe("a walk");
    expect(journal.getUndecryptableJournals()).toEqual([]);
    expect(openModals()).toEqual([]);
  }, 10_000);

  it("doesn't keep the next account waiting", async () => {
    vi.resetModules();
    const journal = await import("./journal");
    const freshKeyring = await import("./keyring");
    await freshKeyring.loadKeys();
    await freshKeyring.adoptKeyFor((await freshKeyring.getStoredSalt())!);
    const [mine, theirs] = [await entry("a", "mine"), await entry("b", "theirs")];
    vi.useFakeTimers();
    try {
      mocks.quillFailures = 5;
      journal.applyEntries([mine]);
      // The fifth wait is the longest so far, 16 seconds.
      await vi.advanceTimersByTimeAsync(15_000);
      expect(mocks.quillFailures).toBe(0);

      journal.clearJournals();
      journal.applyEntries([theirs]);
      vi.useRealTimers();
      await vi.waitFor(() =>
        expect(Object.keys(journal.getJournalCache().journalsById)).toEqual([
          "b",
        ])
      );
    } finally {
      vi.useRealTimers();
      mocks.quillFailures = 0;
    }
  });

  it("doesn't keep the next account waiting if this one is closed meanwhile", async () => {
    vi.resetModules();
    const journal = await import("./journal");
    const freshKeyring = await import("./keyring");
    await freshKeyring.loadKeys();
    await freshKeyring.adoptKeyFor((await freshKeyring.getStoredSalt())!);
    const [mine, theirs] = [await entry("a", "mine"), await entry("b", "theirs")];
    vi.useFakeTimers();
    try {
      mocks.quillFailures = 1;
      mocks.onQuillFailure = () => {
        journal.clearJournals();
        journal.applyEntries([theirs]);
      };
      journal.applyEntries([mine]);
      // The wait before the next try would be a second.
      await vi.advanceTimersByTimeAsync(500);
      vi.useRealTimers();
      await vi.waitFor(() =>
        expect(Object.keys(journal.getJournalCache().journalsById)).toEqual([
          "b",
        ])
      );
    } finally {
      vi.useRealTimers();
      mocks.quillFailures = 0;
      mocks.onQuillFailure = () => {};
    }
  });
});

describe("entries that can't be decrypted", () => {
  const corrupt = async (id: string) =>
    entry(id, "text", { iv: Buffer.from(new Uint8Array(12)).toString("base64") });

  it("are reported once, when everything is loaded", async () => {
    await apply(await corrupt("bad"), await entry("good", "text"));
    expect(cached().bad.decryptionFailed).toBe(true);
    expect(openModals()).toEqual([]);

    markLoaded();
    await vi.waitFor(() =>
      expect(openModals()).toEqual(["UndecryptableJournals"])
    );
    expect(getUndecryptableJournals().map(({ id }) => id)).toEqual(["bad"]);
    await apply(await entry("another", "text"));
    expect(openModals()).toEqual(["UndecryptableJournals"]);
  });

  it("block the app only if every one fails", async () => {
    await apply(await corrupt("a"), await corrupt("b"));
    markLoaded();
    await vi.waitFor(() => expect(openModals()).toEqual(["DecryptionError"]));
  });

  // The password was changed elsewhere, and the app asks for the new one.
  it("aren't reported while their key is missing, and are readable once it's there", async () => {
    const next = await newKey("new password");
    await makeCurrent(next);
    const entries = [await entry("a", "after the change")];
    cryptoItems.clear();
    keyring.forgetKeys();
    await makeCurrent(await newKey("password"));

    await apply(...entries);
    markLoaded();
    await vi.waitFor(() => expect(getJournalCache().loaded).toBe(true));
    expect(cached().a.decryptionFailed).toBe(true);
    expect(openModals()).toEqual([]);

    await makeCurrent(next);
    retryDecryption();
    await vi.waitFor(() =>
      expect(cached().a.plaintext).toBe("after the change")
    );
    expect(journalIndex.search("after")).toEqual(["a"]);
  });
});
