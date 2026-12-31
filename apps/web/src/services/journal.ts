// The decrypted entries, in memory only. They're what the lists and the search
// show, as the "journal" query. `sync/account.ts` passes on every entry that is
// on this device, and then each one that changes.
import { queryClient } from "src/pages/_app";
import { store } from "src/store";
import { setModal } from "src/store/modal";
const { Index } = require("flexsearch");

import {
  decryptEntry,
  hasKeyFor,
  UnknownKeyError,
} from "src/services/keyring";
import type { LocalEntry } from "src/services/sync/database";

export const journalIndex = new Index({
  preset: "default",
  tokenize: "full",
  resolution: 5,
});

export type CachedJournal = LocalEntry & {
  plaintext?: string;
  // Set when the ciphertext can't be decrypted
  // (e.g. it was encrypted with a key from before a password change).
  decryptionFailed?: boolean;
};

export type JournalCache = {
  journalsById: Record<string, CachedJournal>;
  journalsByPromptId: Record<string, Set<string>>;
  // Whether this device has had all the entries. Until then, an empty list
  // doesn't mean that there are none.
  loaded: boolean;
};

function emptyCache() {
  return {
    journalsById: {},
    journalsByPromptId: {},
    loaded: false,
    /** Entries that can't be shown until their key is found. */
    locked: new Map<string, LocalEntry>(),
  };
}
type Cache = JournalCache & ReturnType<typeof emptyCache>;

let quill: { setContents(ops: unknown): void; getText(): string } | undefined;
/** The password was changed elsewhere, and the app is getting the new key. */
let isAwaitingKey = false;
// Closing the account replaces this object. Each change keeps using the one it
// started with, so one that is still running then can't fill the new cache.
let currentCache: Cache = emptyCache();
/** The copy that components have. A new one for each change. */
let publishedCache: JournalCache = currentCache;
let changes = Promise.resolve();
let pendingEntries: (LocalEntry & { _deleted?: boolean })[] = [];

/** The decrypted entries as they are now. */
export function getJournalCache() {
  return publishedCache;
}

function publish({ journalsById, journalsByPromptId, loaded }: Cache) {
  publishedCache = {
    journalsById: { ...journalsById },
    journalsByPromptId: { ...journalsByPromptId },
    loaded,
  };
  queryClient.setQueryData("journal", publishedCache);
}

/** Changes the cache after the changes made before, unless it was replaced. */
function change(apply: (cache: Cache) => unknown) {
  const cache = currentCache;
  changes = changes
    .then(async () => {
      if (cache !== currentCache) return;
      await apply(cache);
      if (cache !== currentCache) return;
      publish(cache);
      if (cache.loaded) reportDecryptionFailures();
    })
    .catch((error) => {
      console.error("Unable to update the entries", (error as Error)?.name);
    });
}

/** Adds entries to the lists and the search, or updates or removes them there. */
export function applyEntries(entries: (LocalEntry & { _deleted?: boolean })[]) {
  if (!entries.length) return;
  pendingEntries.push(...entries);
  // What is added until the change runs is part of it.
  if (pendingEntries.length > entries.length) return;
  change(async (cache) => {
    for (const { _deleted, ...entry } of pendingEntries.splice(0)) {
      if (cache !== currentCache) return;
      if (_deleted || entry.status === "DELETED") removeJournal(entry.id, cache);
      else await processJournal(entry, cache);
    }
  });
}

/** Notes that this device has had all the entries. */
export function markLoaded() {
  change((cache) => (cache.loaded = true));
}

/**
 * Notes that the current key is being looked for. Until retryDecryption(), an
 * entry without a key keeps the text it had, or isn't listed yet if it's new.
 */
export function awaitKey() {
  isAwaitingKey = true;
}

/** Tries the entries that couldn't be decrypted again, after a key was added. */
export function retryDecryption() {
  isAwaitingKey = false;
  change(async (cache) => {
    const locked = [...cache.locked.values()];
    const failed = Object.values(cache.journalsById).filter(
      ({ id, decryptionFailed }) => decryptionFailed && !cache.locked.has(id)
    );
    for (const entry of [...locked, ...failed]) {
      if (cache !== currentCache) return;
      await processJournal(entry, cache);
    }
  });
}

/** Forgets every decrypted entry. Changes still under way are ignored. */
export function clearJournals() {
  for (const id in currentCache.journalsById) journalIndex.remove(id);
  currentCache = emptyCache();
  pendingEntries = [];
  isAwaitingKey = false;
  // The next account's changes are queued behind it.
  stopWaiting();
  reportedFailures.clear();
  publish(currentCache);
}

function removeJournal(id: string, cache: Cache) {
  const prompt = cache.journalsById[id]?.prompt;
  if (prompt) cache.journalsByPromptId[prompt.id]?.delete(id);
  journalIndex.remove(id);
  delete cache.journalsById[id];
  cache.locked.delete(id);
}

/** Ends the wait before Quill is loaded again. */
let stopWaiting = () => {};

function wait(time: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, time);
    stopWaiting = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

/**
 * Loads Quill, which turns an entry into plain text, trying again until that
 * succeeds. It says nothing about the entries if it fails, such as while the
 * connection is lost.
 */
async function loadQuill(cache: Cache) {
  for (let delay = 1000; !quill; delay = Math.min(delay * 2, 30_000)) {
    try {
      const { default: Quill } = await import("quill");
      quill = new Quill(document.createElement("div"));
    } catch (error) {
      console.error("Unable to load Quill", (error as Error)?.name);
      // Before waiting, because nothing would end the wait any more.
      if (cache !== currentCache) return;
      await wait(delay);
      if (cache !== currentCache) return;
    }
  }
  return quill;
}

/** The entry's text without its formatting. */
function toPlaintext(contents: string, reader: NonNullable<typeof quill>) {
  try {
    reader.setContents(JSON.parse(contents));
    return reader.getText();
  } catch (err) {
    return contents;
  }
}

async function processJournal(entry: LocalEntry, cache: Cache) {
  const j: CachedJournal = { ...entry, decryptionFailed: false };
  const { ciphertext, iv, salt } = entry;
  if (ciphertext && iv) {
    const reader = await loadQuill(cache);
    if (!reader) return;
    try {
      const contents = await decryptEntry({ ciphertext, iv, salt });
      j.plaintext = toPlaintext(contents, reader);
    } catch (err) {
      if (isAwaitingKey && err instanceof UnknownKeyError) {
        if (cache === currentCache) cache.locked.set(entry.id, entry);
        return;
      }
      // Don't let one bad journal block the app: flag it and report it once
      // the rest is loaded (see reportDecryptionFailures).
      console.error(`Unable to decrypt journal ${j.id}`, err);
      j.decryptionFailed = true;
      j.plaintext = "";
    }
  }
  if (cache !== currentCache) return;

  removeJournal(j.id, cache);
  cache.journalsById[j.id] = j;
  if (j.status !== "ACTIVE") return;

  journalIndex.add(j.id, j.plaintext || "");
  if (j.prompt) {
    journalIndex.append(j.id, j.prompt.text);
    (cache.journalsByPromptId[j.prompt.id] ??= new Set()).add(j.id);
  }
}

// IDs of undecryptable journals the user has already been told about,
// so a later change doesn't open the same notice again.
const reportedFailures = new Set<string>();

function reportDecryptionFailures() {
  // Without a key for an entry, the password was changed elsewhere, and the
  // app asks for the new one.
  const encrypted = Object.values(currentCache.journalsById).filter(
    (j) => j.ciphertext && j.iv && hasKeyFor(j.salt)
  );
  const failed = encrypted.filter((j) => j.decryptionFailed);
  if (failed.length === 0) return;

  if (failed.length === encrypted.length) {
    // Nothing decrypts, so the key itself is wrong: the local data
    // must be cleared and the password entered again.
    store.dispatch(
      setModal({ name: "DecryptionError", isVisible: true, keepOpen: true })
    );
    return;
  }

  // Only some journals fail: the key is right, so report them and let
  // the user carry on with the rest.
  const unreported = failed.filter((j) => !reportedFailures.has(j.id));
  if (unreported.length === 0) return;
  failed.forEach((j) => reportedFailures.add(j.id));
  store.dispatch(
    setModal({
      name: "UndecryptableJournals",
      isVisible: true,
      keepOpen: false,
    })
  );
}

export function getUndecryptableJournals() {
  return Object.values(currentCache.journalsById).filter(
    (j) => j.decryptionFailed
  );
}
