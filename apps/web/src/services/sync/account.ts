// Opens the signed-in account's entries on this device and keeps them synced.
// Only load this with import() once a user has signed in, because it brings
// RxDB along.
import { filter } from "rxjs";
import type { RxCollection, RxDocumentData } from "rxdb/plugins/core";
import { unlockAgain } from "src/services/crypto";
import {
  applyEntries,
  awaitKey,
  clearJournals,
  markLoaded,
  retryDecryption,
} from "src/services/journal";
import { hasKeyFor } from "src/services/keyring";
import { journalStore } from "src/services/localForage";
import { onConnectionChange, rpc } from "src/services/rpc";
import {
  type LocalEntry,
  openDatabase,
  read,
  type RefusedEntry,
} from "./database";
import { setNotReady, setReady } from "./ready";
import { type Replication, startReplication } from "./replication";
import { resetSyncStatus, updateSyncStatus } from "./status";
import { tidyKeys } from "./tidyKeys";

const RETRY_TIME = 1000;

type Account = Awaited<ReturnType<typeof openAccount>>;
let account: Account | null = null;
let work: Promise<unknown> = Promise.resolve();

/** Starts and stops one at a time, in the order they were asked for. */
function inTurn<T>(task: () => Promise<T>): Promise<T> {
  const result = work.then(task);
  work = result.catch(() => {});
  return result;
}

const sleep = (time: number) =>
  new Promise((resolve) => setTimeout(resolve, time));

/**
 * Opens the account's entries and starts syncing them, once there is a current
 * key. If the account is already open, it only starts syncing again where that
 * had stopped. Another account that is open is closed first.
 */
export function startAccount(userId: string): Promise<void> {
  return inTurn(async () => {
    if (account?.userId !== userId || account.isClosed()) {
      await closeAccount();
      account = await openAccount(userId);
    }
    account.startSyncing();
  });
}

/**
 * Closes the account that is open, if any. Its decrypted entries are forgotten
 * at once. When this resolves, nothing is written any more, and another tab can
 * sync.
 */
export function stopAccount(): Promise<void> {
  account?.leave();
  return inTurn(closeAccount);
}

async function closeAccount() {
  const closing = account;
  account = null;
  await closing?.close();
}

/** Stops syncing in this tab, until startAccount() is called. */
export function pauseSyncing(): Promise<void> {
  return inTurn(async () => account?.stopSyncing());
}

function fromAccount<T>(task: (account: Account) => Promise<T>): Promise<T> {
  return inTurn(async () => {
    if (!account) throw new Error("The account isn't open");
    return task(account);
  });
}

/**
 * How many versions only this device has: changes that the server hasn't
 * confirmed, and versions that were set aside, which it's never sent.
 */
export function countUnsynced(): Promise<number> {
  return fromAccount((account) => account.countUnsynced());
}

export interface PendingEdits {
  /** How many are waiting to be synced. */
  waiting: number;
  /** The entries whose text the server refused, and why. */
  refused: Pick<RefusedEntry, "id" | "reason">[];
}

/**
 * The changes that the server doesn't have. Those that need an earlier password
 * first are left out, and so are deletions that the server refused,
 * which have no text to lose.
 */
export function countPendingEdits(): Promise<PendingEdits> {
  return fromAccount((account) => account.countPendingEdits());
}

/**
 * Passes on every row of a collection, and then each one that changes, in this
 * tab or another. It isn't one of RxDB's live queries, because those never work
 * again once a read has failed.
 */
async function follow<Row extends { id: string }>(
  collection: RxCollection<Row>,
  signal: AbortSignal,
  onRows: (rows: RxDocumentData<Row>[]) => void
) {
  const writtenAt = new Map<string, number>();

  // A row that is read can be older than a change that came meanwhile.
  function pass(rows: RxDocumentData<Row>[]) {
    if (signal.aborted) return;
    const current = rows.filter(({ id, _meta }) => {
      if (_meta.lwt < (writtenAt.get(id) ?? 0)) return false;
      writtenAt.set(id, _meta.lwt);
      return true;
    });
    if (current.length) onRows(current);
  }

  const subscription = collection.eventBulks$
    .pipe(filter(({ isLocal }) => !isLocal))
    .subscribe(({ events }) =>
      pass(events.map(({ documentData }) => documentData))
    );
  signal.addEventListener("abort", () => subscription.unsubscribe());

  while (!signal.aborted) {
    try {
      const docs = await read(collection.find());
      return pass(docs.map((doc) => doc.toJSON(true) as RxDocumentData<Row>));
    } catch (error) {
      if (signal.aborted) return;
      console.error("Unable to read entries", (error as Error)?.name);
      await sleep(RETRY_TIME);
    }
  }
}

async function openAccount(userId: string) {
  const db = await openDatabase(userId);
  const leaving = new AbortController();
  const { signal } = leaving;
  let replication: Replication | null = null;
  let isLoaded = false;
  let isChecking = true;
  /** The salt of an unknown key that is already being looked for. */
  let missingSalt: string | null = null;
  const dirty = new Set<string>();
  const refused = new Set<string>();
  /** Entries that aren't synced yet may still need an earlier key. */
  let isUntidy = false;
  let tidying: Promise<void> = Promise.resolve();

  clearJournals();
  resetSyncStatus();
  const stopListening = onConnectionChange((connected) => {
    // Errors from before are about the lost connection.
    updateSyncStatus(connected ? { connected, syncFailed: false } : { connected });
    if (connected) replication?.resync();
  });

  follow(db.refused, signal, (rows) => {
    updateSet(refused, rows, () => true);
    updateSyncStatus({ refused: refused.size });
  });
  follow(db.entries, signal, (rows) => {
    updateSet(dirty, rows, (entry) => entry.dirty);
    updateSyncStatus({ unsynced: dirty.size });
    tidyOnceSynced();
    // First, so that the lists know that the key is being looked for.
    findMissingKey(rows);
    applyEntries(rows.map(({ _meta, _rev, _attachments, ...entry }) => entry));
  }).then(() =>
    // Afterwards, so that the lists don't appear without the entries.
    follow(db.markers, signal, () => {
      isLoaded = true;
      markLoaded();
    })
  );
  setReady({ userId, db });

  function stopChecking() {
    isChecking = false;
    updateSyncStatus({ isChecking });
  }

  /** What is on the server is now on this device. */
  async function finishFirstPull() {
    if (signal.aborted) return;
    stopChecking();
    await db.markers.insertIfNotExists({ id: "loaded" });
    // The entries that the app kept before it had this database.
    await journalStore.clear();
    // Also if some entries aren't synced, because one that is refused never
    // is. It keeps the keys that they need.
    tidy();
    isUntidy = dirty.size > 0;
  }

  function tidyOnceSynced() {
    if (!isUntidy || dirty.size || signal.aborted) return;
    isUntidy = false;
    tidy();
  }

  function tidy() {
    tidying = tidying
      .then(() => tidyKeys({ userId, db }))
      .catch((error) =>
        console.error("Unable to drop earlier keys", (error as Error)?.name)
      );
  }

  /** If another tab is the one that syncs, this one has nothing to wait for. */
  async function waitForSyncingTab() {
    while (!signal.aborted && isChecking) {
      if (isLoaded && replication && !db.isLeader()) {
        const isLed = await db.leaderElector().hasLeader();
        if (signal.aborted) return;
        if (isLed && !db.isLeader()) return stopChecking();
      }
      await sleep(250);
    }
  }

  /**
   * Only the tab that syncs is told that the password was changed. The others
   * see it from an entry that came from the server with a new salt.
   */
  function findMissingKey(rows: LocalEntry[]) {
    const isLeading = replication && db.isLeader();
    if (isLeading) return;
    const unreadable = rows.find(
      ({ dirty, ciphertext, salt }) => !dirty && ciphertext && !hasKeyFor(salt)
    );
    if (!unreadable || unreadable.salt === missingSalt) return;
    missingSalt = unreadable.salt;
    findCurrentKey();
  }

  function findCurrentKey() {
    awaitKey();
    unlockAgain().catch((error) =>
      console.error("Unable to find the current key", error)
    );
  }

  function leave() {
    if (signal.aborted) return;
    leaving.abort();
    stopListening();
    setNotReady();
    clearJournals();
    resetSyncStatus();
  }

  async function stopSyncing() {
    const stopping = replication;
    replication = null;
    await stopping?.stop();
  }

  const findDirty = () => read(db.entries.find({ selector: { dirty: true } }));

  return {
    userId,
    leave,
    stopSyncing,
    /** Another tab may have closed it by removing the database. */
    isClosed: () => db.closed,
    startSyncing() {
      // Writes may have waited for the key that there is now.
      setReady({ userId, db });
      updateSyncStatus({});
      // Also in a tab that isn't the one that syncs, and never stopped.
      retryDecryption();
      if (replication) return;

      const started = startReplication(db, rpc.sync, {
        staleKey() {
          if (replication === started) replication = null;
          if (!signal.aborted) findCurrentKey();
        },
        error(error) {
          if (signal.aborted) return;
          if (error) console.error("Syncing failed", error);
          updateSyncStatus({ syncFailed: error !== null });
        },
      });
      replication = started;
      started.firstPull
        .then(finishFirstPull)
        .catch((error) =>
          console.error("Unable to finish loading", (error as Error)?.name)
        );
      waitForSyncingTab().catch(() => {});
    },
    async countUnsynced() {
      const setAside = await read(db.setAside.find());
      return (await findDirty()).length + setAside.length;
    },
    async countPendingEdits() {
      const edits = await findDirty();
      const reasons = await read(
        db.refused.findByIds(edits.map(({ id }) => id))
      );
      const refused = edits.flatMap(({ id, ciphertext }) => {
        const reason = reasons.get(id)?.reason;
        if (!reason || reason === "UNKNOWN_KEY" || !ciphertext) return [];
        return [{ id, reason }];
      });
      return { waiting: edits.length - reasons.size, refused };
    },
    async close() {
      leave();
      await stopSyncing();
      await tidying;
      // Or it goes on being the tab that syncs, without doing so.
      await db.close();
    },
  };
}

function updateSet<Row extends { id: string; _deleted: boolean }>(
  ids: Set<string>,
  rows: Row[],
  belongs: (row: Row) => boolean
) {
  for (const row of rows) {
    if (!row._deleted && belongs(row)) ids.add(row.id);
    else ids.delete(row.id);
  }
}
