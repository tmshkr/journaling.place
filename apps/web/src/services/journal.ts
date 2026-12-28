import { queryClient } from "src/pages/_app";
import { JournalStatus } from "@prisma/client";
import { store } from "src/store";
import { setNetworkStatus, NetworkStatus } from "src/store/network";
import { rpc } from "src/services/rpc";
import { setModal } from "src/store/modal";
const { Index } = require("flexsearch");

import { decrypt, isKeySet } from "src/services/crypto";
import { toArrayBuffer } from "src/utils/buffer";
import { journalStore } from "src/services/localForage";

export const journalIndex = new Index({
  preset: "default",
  tokenize: "full",
  resolution: 5,
});

export type CachedJournal = {
  id: string;
  authorId: string;
  promptId?: string | null;
  ciphertext?: ArrayBuffer | null;
  iv?: Uint8Array | null;
  plaintext?: string;
  // Set when the ciphertext can't be decrypted with the current key
  // (e.g. it was encrypted with a key from before a password change).
  decryptionFailed?: boolean;
  status: JournalStatus;
  createdAt: Date | string;
  updatedAt: Date | string;
  prompt: {
    id: string;
    text: string;
  } | null;
};

export type JournalCache = {
  journalsById: Record<string, CachedJournal>;
  journalsByPromptId: Record<string, Set<string>>;
  ts: number;
};

function emptyCache(): JournalCache {
  return { journalsById: {}, journalsByPromptId: {}, ts: 0 };
}

let quill;
// A reset replaces this object. Each sync keeps using the one it started with,
// so one that is still running during a reset can't change the new cache.
let currentCache = emptyCache();

async function loadCache(cache: JournalCache) {
  console.log("Loading journals from IndexedDB");
  const savedJournals: CachedJournal[] = [];
  await journalStore.iterate(function (value, key) {
    if (key === "ts") {
      cache.ts = value as number;
    } else {
      savedJournals.push(value as CachedJournal);
    }
  });

  for (let j of savedJournals) {
    await processJournal(j, cache).catch((err) => {
      console.error("Error processing journal", err);
    });
  }
  console.log("Done loading journals from IndexedDB");
}

async function processJournal(j: CachedJournal, cache: JournalCache) {
  cache.journalsById[j.id] = j;

  j.decryptionFailed = false;
  if (j.ciphertext && j.iv) {
    let decrypted: string | null = null;
    try {
      decrypted = await decrypt(j.ciphertext as ArrayBuffer, j.iv as Uint8Array);
    } catch (err) {
      // Don't let one bad journal block the app: flag it and report it once
      // the sync is done (see reportDecryptionFailures).
      console.error(`Unable to decrypt journal ${j.id}`, err);
      j.decryptionFailed = true;
      j.plaintext = "";
    }

    if (decrypted !== null) {
      try {
        quill.setContents(JSON.parse(decrypted));
        j.plaintext = quill.getText();
      } catch (err) {
        j.plaintext = decrypted;
      }
    }
  }

  if (j.status === JournalStatus.ACTIVE) {
    journalIndex.add(j.id, j.plaintext || "");
    if (j.prompt) {
      journalIndex.append(j.id, j.prompt.text);
      if (cache.journalsByPromptId[j.prompt.id]) {
        cache.journalsByPromptId[j.prompt.id].add(j.id);
      } else {
        cache.journalsByPromptId[j.prompt.id] = new Set([j.id]);
      }
    }
  } else {
    journalIndex.remove(j.id);
    if (j.promptId) {
      cache.journalsByPromptId[j.promptId]?.delete(j.id);
    }
  }
}

interface SyncParams {
  reset: boolean;
}

/** Empties the journal cache and search index, in memory and in IndexedDB. */
export async function clearCache() {
  console.log("Resetting journal cache");
  for (const id in currentCache.journalsById) journalIndex.remove(id);
  // Replaced before anything is awaited, so that syncs already running stop
  // writing to journalStore.
  currentCache = emptyCache();
  await journalStore.clear();
  await journalStore.setItem("ts", 0);
}

export async function sync(params?: SyncParams) {
  if (params?.reset) await clearCache();
  const cache = currentCache;

  console.log("Syncing journals");
  if (!isKeySet()) {
    console.log("No key set, returning empty cache");
    await queryClient.cancelQueries({ queryKey: "journal" });
    return emptyCache();
  }

  if (!quill) {
    const Quill = await import("quill").then((value) => value.default);
    quill = new Quill(document.createElement("div"));
  }

  if (cache.ts === 0) {
    await loadCache(cache);
  }

  return getJournals(cache);
}

async function getJournals(
  cache: JournalCache,
  cursor?: string
): Promise<JournalCache> {
  store.dispatch(setNetworkStatus(NetworkStatus.pending));
  const { journals, ts, nextCursor } = await rpc.journal.getJournals({
    cursor,
    ts: cache.ts,
  });

  for (const j of journals) {
    if (j.ciphertext && j.iv) {
      (j as CachedJournal).ciphertext = toArrayBuffer(j.ciphertext.data);
      (j as CachedJournal).iv = new Uint8Array(j.iv.data);
    }
    if (cache === currentCache) journalStore.setItem(j.id, j);
    await processJournal(j as CachedJournal, cache);
  }

  if (nextCursor) {
    return getJournals(cache, nextCursor);
  }

  cache.ts = ts;
  store.dispatch(setNetworkStatus(NetworkStatus.succeeded));
  if (cache === currentCache) {
    await journalStore.setItem("ts", ts);
    reportDecryptionFailures();
  }
  return cache;
}

// IDs of undecryptable journals the user has already been told about,
// so a later sync doesn't open the same notice again.
const reportedFailures = new Set<string>();

function reportDecryptionFailures() {
  const encrypted = Object.values(currentCache.journalsById).filter(
    (j) => j.ciphertext && j.iv && j.status !== JournalStatus.DELETED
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
    (j) => j.decryptionFailed && j.status !== JournalStatus.DELETED
  );
}
