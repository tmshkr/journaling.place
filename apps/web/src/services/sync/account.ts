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
import { canDecrypt, createKeyCheck } from "src/services/keyCheck";
import {
  addPreviousPassword,
  getCurrentKey,
  hasKeyFor,
} from "src/services/keyring";
import { journalStore } from "src/services/localForage";
import { onConnectionChange, resetRpc, rpc } from "src/services/rpc";
import { store } from "src/store";
import { closeModal, setLockedEdits } from "src/store/modal";
import { type SetAsideVersion, setVersions } from "src/store/setAside";
import {
  type JournalDatabase,
  listAccounts,
  type LocalEntry,
  openDatabase,
  read,
  type RefusedEntry,
  type SetAsideReason,
} from "./database";
import { setNotReady, setReady } from "./ready";
import { type Replication, startReplication } from "./replication";
import { findSetAside, forgetDiscarded, isLocked, setAside } from "./setAside";
import { resetSyncStatus, updateSyncStatus } from "./status";
import { tidyKeys } from "./tidyKeys";

// So that they're there without a connection, once the entries are open.
export {
  discardVersion,
  loadVersion,
  saveAsNewEntry,
  useThisVersion,
} from "./review";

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
  return inTurn(async () => (await switchTo(userId)).startSyncing());
}

/**
 * Opens the account's entries, if they aren't open, and lets writes go on that
 * waited for that or for a key. Nothing is synced until startAccount() is
 * called.
 */
export function openWithoutSyncing(userId: string): Promise<void> {
  return inTurn(async () => {
    const opened = await switchTo(userId);
    await opened.stopSyncing();
    opened.resume();
  });
}

async function switchTo(userId: string) {
  if (account?.userId === userId && !account.isClosed()) return account;
  await closeAccount();
  account = await openAccount(userId);
  return account;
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
  /** How many of them the server has refused, so that they never sync. */
  refused: number;
  /** Versions that were set aside, which the server is never sent. */
  setAside: number;
  /** How many of them for each reason. */
  setAsideBecause: Record<SetAsideReason, number>;
}

/**
 * Runs a task on the database of the user's account, also while that isn't
 * open, such as because the app is still looking for the key.
 *
 * @returns Null if this device has no database for the account.
 */
function inDatabase<T>(task: (db: JournalDatabase) => Promise<T>) {
  return inTurn(async () => {
    if (account && !account.isClosed()) return task(account.db);
    const userId = getAccountUser()?.id;
    if (!userId) return null;
    // Opening it would create one, which is fine if the browser can't tell.
    const accounts = await listAccounts().catch(() => [userId]);
    if (!accounts.includes(userId)) return null;
    const db = await openDatabase(userId);
    try {
      return await task(db);
    } finally {
      await db.close();
    }
  });
}

/**
 * Counts what only this device has of the user's account.
 *
 * @param unsavedIds Entries with typed text that isn't stored, to count too.
 */
export async function countUnsynced(
  unsavedIds: string[] = []
): Promise<UnsyncedCount> {
  const count = await inDatabase((db) => countIn(db, unsavedIds));
  return (
    count ?? {
      edits: new Set(unsavedIds).size,
      refused: 0,
      setAside: 0,
      setAsideBecause: { edited: 0, deleted: 0, locked: 0 },
    }
  );
}

/**
 * The texts on this device that were encrypted with the key for a salt, to
 * check a password with. The server may not have any.
 */
export async function findSamples(salt: string) {
  return (await inDatabase((db) => findSamplesIn(db, salt))) ?? [];
}

async function findSamplesIn(db: JournalDatabase, salt: string) {
  const inPlace = await read(db.entries.find({ selector: { salt } }));
  const setAside = await read(db.setAside.find());
  const entries = [
    ...inPlace.map((doc) => doc.toMutableJSON()),
    ...setAside.map((doc) => doc.toMutableJSON().entry),
  ];
  return entries.flatMap((entry) => {
    const { ciphertext, iv } = entry;
    return entry.salt === salt && ciphertext && iv ? [{ ciphertext, iv }] : [];
  });
}

const findDirty = (db: JournalDatabase) =>
  read(db.entries.find({ selector: { dirty: true } }));

/**
 * Those of the edits whose text the server refuses, and why. One that needs an
 * earlier password isn't among them, because it syncs once the user enters it.
 */
async function findRefused(
  db: JournalDatabase,
  edits: Pick<LocalEntry, "id" | "ciphertext">[]
) {
  const rows = await read(db.refused.findByIds(edits.map(({ id }) => id)));
  return edits.flatMap(({ id, ciphertext }) => {
    const reason = rows.get(id)?.reason;
    if (!reason || reason === "UNKNOWN_KEY" || !ciphertext) return [];
    return [{ id, reason }];
  });
}

async function countIn(
  db: JournalDatabase,
  unsavedIds: string[]
): Promise<UnsyncedCount> {
  // In this order, because an edit that is set aside moves the same way.
  const dirty = (await findDirty(db)).map((doc) => doc.toMutableJSON());
  const setAside = await read(db.setAside.find());
  // Also those that the user has discarded, which aren't sent.
  const isCounted = new Set(await findSetAside(db, dirty));
  const edits = dirty.filter((entry) => !isCounted.has(entry));
  const refused = await findRefused(db, edits);
  const setAsideBecause = { edited: 0, deleted: 0, locked: 0 };
  let kept = 0;
  for (const { reason } of setAside) {
    if (reason === "discarded") continue;
    setAsideBecause[reason]++;
    kept++;
  }
  return {
    edits: new Set([...edits.map(({ id }) => id), ...unsavedIds]).size,
    refused: refused.length,
    setAside: kept,
    setAsideBecause,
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
 * Tries a password on the versions that were set aside and need an earlier one.
 *
 * @returns False if it decrypts none of them.
 */
export function unlockVersions(password: string): Promise<boolean> {
  return fromAccount((account) => account.unlockVersions(password));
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
  const setAsideVersions = new Map<string, SetAsideVersion>();
  /** Entries with a version that is noted as discarded. */
  const discarded = new Set<string>();
  /** Entries that aren't synced yet may still need an earlier key. */
  let isUntidy = false;
  let tidying: Promise<void> = Promise.resolve();

  clearJournals();
  resetSyncStatus();
  const stopListening = onConnectionChange((connected) => {
    // Errors from before are about the lost connection.
    updateSyncStatus(
      connected ? { connected, syncFailed: false } : { connected }
    );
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
  follow(db.setAside, signal, (rows) => {
    for (const { id, entryId, reason, createdAt, _deleted } of rows) {
      if (_deleted || reason === "discarded") setAsideVersions.delete(id);
      else setAsideVersions.set(id, { id, entryId, reason, createdAt });
      if (_deleted) discarded.delete(entryId);
      else if (reason === "discarded") discarded.add(entryId);
    }
    if (rows.some(({ entryId }) => discarded.has(entryId))) forget();
    const placeOf = (version: SetAsideVersion) =>
      `${version.entryId} ${version.createdAt}`;
    const versions = [...setAsideVersions.values()].sort((a, b) =>
      placeOf(a) < placeOf(b) ? -1 : 1
    );
    store.dispatch(setVersions(versions));
  });
  follow(db.entries, signal, (rows) => {
    updateSet(dirty, rows, (entry) => entry.dirty);
    updateSyncStatus({ unsynced: dirty.size });
    tidyOnceSynced();
    if (rows.some(({ id }) => discarded.has(id))) forget();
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

  function forget() {
    forgetDiscarded(db).catch((error) => {
      if (signal.aborted) return;
      console.error("Unable to forget a version", (error as Error)?.name);
    });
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
    addMissingKeyCheck();
    isUntidy = dirty.size > 0;
  }

  function tidyOnceSynced() {
    if (!isUntidy || dirty.size || signal.aborted) return;
    isUntidy = false;
    tidy();
    addMissingKeyCheck();
  }

  function tidy() {
    tidying = tidying
      .then(() => tidyKeys({ userId, db }))
      .catch((error) =>
        console.error("Unable to drop earlier keys", (error as Error)?.name)
      );
  }

  /**
   * Gives an account from before there were key checks one, for the current key.
   * Only if that key decrypts every entry: with one that has another key, the
   * account has two passwords, and a check would shut one of them out for good.
   * So it waits until everything is synced, because the server may have another
   * text for an entry that was edited here. If this fails, the next page that
   * opens the account tries again.
   */
  function addMissingKeyCheck() {
    const add = async () => {
      const current = getCurrentKey();
      if (!current) return;
      const { key, salt } = current;
      const stored = await rpc.sync.getKeyCheck(undefined, { signal });
      if (stored.salt !== salt || stored.keyCheck) return;
      if ((await findDirty(db)).length) return;
      for (const sample of await findSamplesIn(db, salt)) {
        if (!(await canDecrypt(key, sample))) return;
      }
      const keyCheck = await createKeyCheck(key);
      // Another device may be first, and then that one's check stays. If another
      // account has signed in, the server refuses this one's salt.
      await rpc.sync.addKeyCheck({ salt, keyCheck }, { signal });
    };
    add().catch((error) => {
      if (signal.aborted) return;
      console.error("Unable to add a key check", (error as Error)?.name);
    });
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
    const docs = await read(db.entries.findByIds(refusals.map(({ id }) => id)));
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
      const locked = await findLockedEdits();
      const refusals = await read(
        db.refused.findByIds(locked.map(({ id }) => id))
      );
      if (signal.aborted || question !== latestQuestion) return;
      const isNew = ({ id }: LocalEntry) => {
        const refusal = refusals.get(id);
        return !refusal?.base && !refusal?.server;
      };
      store.dispatch(
        setLockedEdits({
          count: locked.length,
          neverSynced: locked.filter(isNew).length,
        })
      );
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

  /** Tries a password on texts. Returns false if it decrypts none of them. */
  async function unlock(locked: LocalEntry[], password: string) {
    const unlocked = await addKeysFor(locked, password);
    if (!unlocked.length) return false;
    retryDecryption();
    // An entry can still have the text of a version that was set aside, if the
    // server's hasn't taken its place yet. It then syncs after all.
    await noteAnswered(unlocked);
    return true;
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
    store.dispatch(setLockedEdits({ count: 0, neverSynced: 0 }));
    store.dispatch(setVersions([]));
    // It shows decrypted texts.
    store.dispatch(closeModal("ReviewVersions"));
    resetSyncStatus();
  }

  async function stopSyncing() {
    const stopping = replication;
    replication = null;
    await stopping?.stop();
  }

  /** Goes on with what may have waited for the key that there is now. */
  function resume() {
    setReady({ userId, db });
    updateSyncStatus({});
    retryDecryption();
  }

  function startSyncing() {
    // Also in a tab that isn't the one that syncs, and never stopped.
    resume();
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
    resume,
    startSyncing,
    stopSyncing,
    /** Another tab may have closed it by removing the database. */
    isClosed: () => db.closed,
    unlockEdits: async (password: string) =>
      unlock(await findLockedEdits(), password),
    async unlockVersions(password: string) {
      const locked: LocalEntry[] = [];
      for (const row of await read(db.setAside.find())) {
        const { entry } = row.toMutableJSON();
        if (await isLocked(entry)) locked.push(entry);
      }
      return unlock(locked, password);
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
      return {
        waiting: edits.length - reasons.size,
        refused: await findRefused(db, edits),
      };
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

/**
 * Adds the keys that an earlier password makes for the locked texts, if it's
 * the right one, and returns the texts that can be decrypted now.
 */
async function addKeysFor(locked: LocalEntry[], password: string) {
  const unlocked: LocalEntry[] = [];
  for (const salt of new Set(locked.map((entry) => entry.salt))) {
    const entries = locked.filter((entry) => entry.salt === salt);
    const isRight = await addPreviousPassword({
      password,
      salt,
      samples: entries.map(({ ciphertext, iv }) => ({
        ciphertext: ciphertext!,
        iv: iv!,
      })),
    });
    if (isRight) unlocked.push(...entries);
  }
  return unlocked;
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
