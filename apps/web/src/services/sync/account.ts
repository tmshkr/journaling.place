// Opens the signed-in account's entries on this device and keeps them synced.
// Only load this with import() once a user has signed in, because it brings
// RxDB along.
import { ORPCError } from "@orpc/client";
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
import {
  getAccountUser,
  getSessionUser,
  refreshSession,
} from "src/services/authClient";
import { addPreviousPassword, hasKeyFor } from "src/services/keyring";
import { journalStore } from "src/services/localForage";
import { onConnectionChange, resetRpc, rpc } from "src/services/rpc";
import { store } from "src/store";
import { setLockedEdits } from "src/store/modal";
import {
  type JournalDatabase,
  listAccounts,
  type LocalEntry,
  openDatabase,
  read,
  type RefusedEntry,
} from "./database";
import { setNotReady, setReady } from "./ready";
import { type Replication, startReplication } from "./replication";
import { findSetAside, isLocked, setAside } from "./setAside";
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

export interface UnsyncedCount {
  /** Entries with changes that the server hasn't confirmed. */
  edits: number;
  /** Versions that were set aside, which the server is never sent. */
  setAside: number;
}

/**
 * Counts what only this device has of the user's account, also while that isn't
 * open, such as because the app is still looking for the key.
 *
 * @param unsavedIds Entries with typed text that isn't stored, to count too.
 */
export function countUnsynced(
  unsavedIds: string[] = []
): Promise<UnsyncedCount> {
  return inTurn(async () => {
    if (account && !account.isClosed()) {
      return countIn(account.db, unsavedIds);
    }
    const userId = getAccountUser()?.id;
    const isStored = userId && (await listAccounts()).includes(userId);
    if (!isStored) return { edits: new Set(unsavedIds).size, setAside: 0 };
    const db = await openDatabase(userId);
    try {
      return await countIn(db, unsavedIds);
    } finally {
      await db.close();
    }
  });
}

const findDirty = (db: JournalDatabase) =>
  read(db.entries.find({ selector: { dirty: true } }));

async function countIn(
  db: JournalDatabase,
  unsavedIds: string[]
): Promise<UnsyncedCount> {
  // In this order, because an edit that is set aside moves the same way.
  const dirty = (await findDirty(db)).map((doc) => doc.toMutableJSON());
  const setAside = await read(db.setAside.find());
  const isCounted = new Set(await findSetAside(db, dirty));
  const edits = dirty.filter((entry) => !isCounted.has(entry));
  return {
    edits: new Set([...edits.map(({ id }) => id), ...unsavedIds]).size,
    setAside: setAside.length,
  };
}

/**
 * Tries a password on the edits that need an earlier one. Those that it
 * decrypts are synced.
 *
 * @returns False if it decrypts none of them.
 */
export function unlockEdits(password: string): Promise<boolean> {
  return fromAccount((account) => account.unlockEdits(password));
}

/**
 * Gives up the edits that need an earlier password: keeps each one for review,
 * still encrypted, and then has the server's version take its place. Closing
 * the tab or a full disk loses none, because an edit stays in place until its
 * copy is stored.
 */
export function setAsideLockedEdits(): Promise<void> {
  return fromAccount((account) => account.setAsideLockedEdits());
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
    askForEarlierPassword();
    if (rows.some(({ isAnswered, _deleted }) => isAnswered && !_deleted)) {
      tryAgain();
    }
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

  /**
   * The connection has no valid session. The app asks the user to sign in again
   * if theirs has expired. If they have done so, it takes a new connection.
   */
  async function renewSession() {
    if (!getSessionUser()) return;
    await refreshSession();
    if (signal.aborted || getSessionUser()?.id !== userId) return;
    await resetRpc();
  }

  function findCurrentKey() {
    awaitKey();
    unlockAgain().catch((error) =>
      console.error("Unable to find the current key", error)
    );
  }

  /**
   * The edits that no key on this device decrypts. The tab that syncs has found
   * that it can't send them. Those that the user has given up are left out.
   */
  async function findLockedEdits() {
    const refusals = await read(
      db.refused.find({ selector: { reason: "UNKNOWN_KEY" } })
    );
    const docs = await read(
      db.entries.findByIds(refusals.map(({ id }) => id))
    );
    const locked: LocalEntry[] = [];
    for (const doc of docs.values()) {
      const entry = doc.toMutableJSON();
      if (entry.dirty && (await isLocked(entry))) locked.push(entry);
    }
    const givenUp = new Set(await findSetAside(db, locked));
    return locked.filter((entry) => !givenUp.has(entry));
  }

  let latestQuestion = 0;

  /** Asks for an earlier password while an edit needs one. */
  async function askForEarlierPassword() {
    const question = ++latestQuestion;
    try {
      const { length } = await findLockedEdits();
      if (signal.aborted || question !== latestQuestion) return;
      store.dispatch(setLockedEdits(length));
    } catch (error) {
      if (signal.aborted) return;
      console.error("Unable to look for edits", (error as Error)?.name);
    }
  }

  /** Has the tab that syncs, which may be another one, try edits again. */
  async function noteAnswered(entries: LocalEntry[]) {
    const refusals = await read(
      db.refused.findByIds(entries.map(({ id }) => id))
    );
    for (const refusal of refusals.values()) {
      await refusal.incrementalPatch({ isAnswered: true });
    }
    await askForEarlierPassword();
  }

  /** Starts syncing again, which tries the entries that were refused. */
  function tryAgain() {
    if (!replication || !db.isLeader()) return;
    inTurn(async () => {
      if (signal.aborted || !replication) return;
      await stopSyncing();
      startSyncing();
    }).catch(() => {});
  }

  function leave() {
    if (signal.aborted) return;
    leaving.abort();
    stopListening();
    setNotReady();
    clearJournals();
    store.dispatch(setLockedEdits(0));
    resetSyncStatus();
  }

  async function stopSyncing() {
    const stopping = replication;
    replication = null;
    await stopping?.stop();
  }

  function startSyncing() {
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
        if (error instanceof ORPCError && error.code === "UNAUTHORIZED") {
          renewSession().catch(() => {});
        }
      },
    });
    replication = started;
    started.firstPull
      .then(finishFirstPull)
      .catch((error) =>
        console.error("Unable to finish loading", (error as Error)?.name)
      );
    waitForSyncingTab().catch(() => {});
  }

  return {
    userId,
    db,
    leave,
    startSyncing,
    stopSyncing,
    /** Another tab may have closed it by removing the database. */
    isClosed: () => db.closed,
    async unlockEdits(password: string) {
      const locked = await findLockedEdits();
      const unlocked: LocalEntry[] = [];
      for (const salt of new Set(locked.map((entry) => entry.salt))) {
        const samples = locked.filter((entry) => entry.salt === salt);
        const isRight = await addPreviousPassword({
          password,
          salt,
          samples: samples.map(({ ciphertext, iv }) => ({
            ciphertext: ciphertext!,
            iv: iv!,
          })),
        });
        if (isRight) unlocked.push(...samples);
      }
      if (!unlocked.length) return false;
      retryDecryption();
      await noteAnswered(unlocked);
      return true;
    },
    async setAsideLockedEdits() {
      const locked = await findLockedEdits();
      for (const entry of locked) await setAside(db, entry, "locked");
      await noteAnswered(locked);
    },
    async countPendingEdits() {
      const edits = await findDirty(db);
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
