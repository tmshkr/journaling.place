// Keeps an account's entries on this device and on the server the same, with
// RxDB's replication. RxDB decides when to pull and push, and remembers what it
// takes the server's version of each entry to be.
//
// Never give the push a `modifier` that returns null: RxDB counts an entry that
// is skipped as sent, and its changes are lost.
import { ORPCError } from "@orpc/client";
import type { RouterClient } from "@orpc/server";
import {
  MAX_CIPHERTEXT_BYTES,
  type PushRow,
  type SyncEntry,
} from "common/sync/schemas.ts";
import {
  cancelRxStorageReplication,
  getAssumedMasterState,
  type RxConflictHandlerInput,
  type RxError,
  type RxReplicationWriteToMasterRow,
  type RxStorageInstanceReplicationState,
  type WithDeleted,
  type WrappedRxStorageInstance,
} from "rxdb/plugins/core";
import { replicateRxCollection } from "rxdb/plugins/replication";
import { filter, firstValueFrom, Subject } from "rxjs";
import {
  currentSalt,
  reencryptEntry,
  UnknownKeyError,
} from "src/services/keyring";
import type { AppRouter } from "trpc-server/src/router";
import { resolveConflict, sameVersion } from "./conflicts";
import {
  type JournalDatabase,
  type LocalEntry,
  read,
  type RefusalReason,
} from "./database";
import { Refusals } from "./refusals";
import { isGivenUp, setAside as keepSetAside } from "./setAside";

/** The procedures of `rpc.sync` that the replication calls. */
export type SyncApi = Pick<
  RouterClient<AppRouter>["sync"],
  "pull" | "push" | "changes"
>;

export interface ReplicationEvents {
  /**
   * The current key isn't the one the server's entries are encrypted with, or
   * the session is another account's now. Nothing with another key was stored.
   * The replication has stopped, and has to be started again once there is a
   * key.
   */
  staleKey(): void;
  /** Syncing failed and is being retried, or, with null, works again. */
  error(error: unknown | null): void;
}

export interface Replication {
  /**
   * Pulls and pushes now, or soon if storing something has just failed. Call it
   * when the connection is back: calls to the server that failed are made again
   * without waiting. Changes on either side do this by themselves.
   */
  resync(): void;
  /**
   * Resolves once everything on the server is on this device. It never does if
   * the replication stops first, or while another tab is the one that syncs.
   */
  firstPull: Promise<void>;
  /** Resolves when nothing will be written or reported any more. */
  stop(): Promise<void>;
}

// RxDB takes a page that isn't full as the last one.
const PULL_PAGE = 100;
// The most that the server takes. The entries can be 16 MiB each.
const SERVER_PULL_PAGE = 20;
// The most rows that the server takes.
const PUSH_ROWS = 20;
// Well under the 100 MiB at which the server closes the connection.
const MAX_PUSH_LENGTH = 32_000_000;
const MAX_RETRY_TIME = 60_000;

type Stored = WithDeleted<LocalEntry>;
type Checkpoint = { seq: number };
type Part = "pull" | "push" | "changes" | "storage";
type Outgoing = { entry: LocalEntry; base: PushRow["base"] };

const stored = (entry: SyncEntry): Stored => ({
  ...entry,
  dirty: false,
  _deleted: entry.status === "DELETED",
});
const sentId = ({ id, contentId, status }: SyncEntry) =>
  `${id}:${contentId}:${status}`;
/** Like sentId, but another one for a change that was undone. */
const writeId = (entry: SyncEntry) => `${sentId(entry)}:${entry.updatedAt}`;

/**
 * Starts syncing the account's entries. If several tabs do this, one of them
 * syncs and another takes over when it closes.
 */
export function startReplication(
  db: JournalDatabase,
  api: SyncApi,
  on: ReplicationEvents,
  { retryTime = 5000 } = {}
): Replication {
  const stopping = new AbortController();
  const { signal } = stopping;
  const resyncs = new Subject<"RESYNC">();
  /** Ends the waits before calls to the server are made again. */
  const callsAgain = new Subject<void>();
  const failing = new Map<Part, unknown>();
  let stoppedByCaller = false;
  let keyIsStale = false;
  /** How often in a row RxDB's replication ended because of a failure. */
  let failures = 0;
  /** Ends the wait after a failure, though not at once. */
  let tryAgainSoon = () => {};

  let finishFirstPull = () => {};
  const firstPull = new Promise<void>((resolve) => (finishFirstPull = resolve));

  function reportSuccess(part: Part) {
    if (signal.aborted || !failing.delete(part)) return;
    if (!failing.size) on.error(null);
  }

  function reportFailure(part: Part, error: unknown) {
    if (signal.aborted) return;
    failing.set(part, error);
    on.error(error);
  }

  /** Pulls each time the server says that something changed. */
  async function watchForChanges() {
    while (!signal.aborted) {
      try {
        const changes = await unlessAborted(signal, () =>
          api.changes(undefined, { signal })
        );
        // The first one comes as soon as the server is watching.
        while (!(await unlessAborted(signal, () => changes.next())).done) {
          reportSuccess("changes");
          resyncs.next("RESYNC");
        }
      } catch (error) {
        reportFailure("changes", error);
      }
      await wait(retryTime, signal, callsAgain);
    }
  }

  /**
   * Runs RxDB's replication, and starts a new one if a failure ends it. The old
   * one has stopped completely by then.
   */
  async function run() {
    let watching: Promise<void> | undefined;
    while (!signal.aborted) {
      try {
        await replicate({
          db,
          api,
          signal,
          resyncs,
          callsAgain,
          retryTime,
          pushesFirst: failures > 0,
          reportSuccess,
          reportFailure,
          onLeading: () => (watching ??= watchForChanges()),
          onSynced: () => (failures = 0),
          onLastPage: finishFirstPull,
          onStaleKey() {
            keyIsStale = true;
            stopping.abort();
          },
        });
      } catch (error) {
        if (!failing.has("storage")) {
          reportFailure("storage", storageError(error));
        }
        const time = Math.min(retryTime * 2 ** failures++, MAX_RETRY_TIME);
        const soonest = performance.now() + retryTime;
        const asked = new Promise<void>((resolve) => (tryAgainSoon = resolve));
        await Promise.race([
          wait(time, signal),
          // Not at once, as a bad connection can come back again and again.
          asked.then(() => wait(soonest - performance.now(), signal)),
        ]);
      }
    }
    await watching;
  }

  // When the database is closed or removed, perhaps by another tab.
  const { onClose } = db.entries;
  const stopOnClose = () => stopping.abort();
  onClose.push(stopOnClose);

  const ended = run().then(() => {
    if (onClose.includes(stopOnClose)) {
      onClose.splice(onClose.indexOf(stopOnClose), 1);
    }
    if (keyIsStale && !stoppedByCaller) on.staleKey();
  });

  return {
    resync() {
      // The caller may take the errors from before to be over.
      if (failing.has("storage")) on.error(failing.get("storage"));
      tryAgainSoon();
      callsAgain.next();
      resyncs.next("RESYNC");
    },
    firstPull,
    stop() {
      stoppedByCaller = true;
      stopping.abort();
      return ended;
    },
  };
}

interface ReplicateOptions {
  db: JournalDatabase;
  api: SyncApi;
  /** Ends it. */
  signal: AbortSignal;
  resyncs: Subject<"RESYNC">;
  /** Ends the waits before calls to the server are made again. */
  callsAgain: Subject<void>;
  retryTime: number;
  /**
   * Whether to pull only once everything here was sent. After a failure, or
   * one that comes from the pull would end each new start before that.
   */
  pushesFirst: boolean;
  reportSuccess(part: Part): void;
  reportFailure(part: Part, error: unknown): void;
  /** This tab is now the one that syncs. */
  onLeading(): void;
  /**
   * The storage works: everything here was sent, or was refused, and noted as
   * such, and a page of what is on the server was stored.
   */
  onSynced(): void;
  /** All that is on the server was stored. */
  onLastPage(): void;
  /** Has to abort the signal. */
  onStaleKey(): void;
}

/**
 * Runs RxDB's replication until the signal is aborted, or throws the error if
 * it can't go on. Either way it writes nothing any more once this settles.
 */
async function replicate({
  db,
  api,
  signal: stopSignal,
  resyncs,
  callsAgain,
  retryTime,
  pushesFirst,
  reportSuccess,
  reportFailure,
  onLeading,
  onSynced,
  onLastPage,
  onStaleKey,
}: ReplicateOptions) {
  // Aborted when this ends, whatever the reason.
  const ending = new AbortController();
  const { signal } = ending;
  let failure: { error: unknown } | undefined;
  /** Work of ours that RxDB may not wait for when it's canceled. */
  const pending = new Set<Promise<unknown>>();
  // What has come of the pull that RxDB is doing.
  let pulled: "nothing" | "a full page" | "the last page" = "nothing";
  // What has worked since this started. RxDB has noted what it pushed, once it
  // has nothing left to push.
  let hasPulled = false;
  let hasSentAll = false;
  let finishFirstPush = () => {};
  const firstPush = new Promise<void>((resolve) => (finishFirstPush = resolve));
  // Not for ever, because the server may take nothing.
  const mayPull = pushesFirst
    ? Promise.race([firstPush, wait(MAX_RETRY_TIME, signal)])
    : undefined;

  const serverErrors = new WeakSet<object>();
  const refusals = new Refusals(db);
  // Ids of entries that have rows in `sent`.
  const withSentVersions = new Set<string>();

  // When each entry was last pushed, by a clock that ticks with each pull and
  // push. Until RxDB has noted the result of a push, that is Infinity.
  let clock = 0;
  const pushedAt = new Map<string, number>();
  // The write of each entry that the server has taken last. A change that was
  // undone has to be sent too, or the entry stays dirty.
  const taken = new Map<string, string>();

  const untilEnding = <T>(work: () => Promise<T>) =>
    unlessAborted(signal, work);

  function track<T>(work: Promise<T>) {
    const settled: Promise<unknown> = work
      .catch(() => {})
      .then(() => pending.delete(settled));
    pending.add(settled);
    return work;
  }

  /** Calls the server. Its errors are reported as they are, for their codes. */
  async function callServer<T>(call: () => Promise<T>) {
    try {
      return await untilEnding(call);
    } catch (error) {
      serverErrors.add(error as object);
      throw error;
    }
  }

  /**
   * Makes a handler for RxDB that reports how it does, and is tried again until
   * it succeeds. It never throws: RxDB would wait before its own retry, and if
   * the database is closed during that, it waits for ever, and so would stop().
   */
  function retrying<Args extends unknown[], Result>(
    part: Part,
    handler: (...args: Args) => Promise<Result>,
    /** Gives what to return when this ends first. */
    onEnding: (...args: Args) => Result
  ) {
    const handle = async (...args: Args) => {
      while (!signal.aborted) {
        try {
          const result = await handler(...args);
          reportSuccess(part);
          return result;
        } catch (error) {
          if (signal.aborted) break;
          const isFromServer = serverErrors.has(error as object);
          const isReportable =
            isFromServer || error instanceof KeyChangedError;
          reportFailure(part, isReportable ? error : storageError(error));
          await wait(retryTime, signal, isFromServer ? callsAgain : undefined);
        }
      }
      return onEnding(...args);
    };
    return (...args: Args) => track(handle(...args));
  }

  /** Writes the entry again, unchanged, for RxDB to consider pushing it. */
  async function touch(id: string) {
    const doc = await read(db.entries.findOne(id));
    await doc?.incrementalModify((entry) => entry);
  }

  /**
   * The entries with changes that RxDB would push, if it knew of them. A
   * refused entry isn't among them, nor one that was pushed and is only waiting
   * to be pulled again.
   */
  async function findUnpushed() {
    const docs = await read(db.entries.find({ selector: { dirty: true } }));
    const noted = await getAssumedMasterState(
      replication.internalReplicationState!,
      docs.map(({ id }) => id)
    );
    return docs.filter((doc) => {
      const pushed = noted[doc.id]?.docData;
      const entry = { ...doc.toMutableJSON(), _deleted: false };
      return (
        !pushed ||
        !db.entries.conflictHandler.isEqual(
          pushed,
          entry,
          "upstream-check-if-equal"
        )
      );
    });
  }

  let isSendingMissed = false;
  let isIdleAgain = false;

  /**
   * Has RxDB push the changes that it has missed. Call it whenever RxDB has
   * nothing left to push.
   *
   * When RxDB starts, and at each resync, it only looks for changes written
   * after its checkpoint, by the device's clock, and drops those that it was
   * told of meanwhile. If the clock was ahead once, or is behind, a change can
   * have an earlier time than the checkpoint, and would never be sent. One that
   * is written while RxDB is idle is pushed whatever its time is.
   *
   * Resyncs that follow each other without a pause can put this off, because
   * RxDB is never idle for a whole search then. Each one comes from a change on
   * the server, so they end, and the edit is safe on the device until then.
   */
  async function sendMissed() {
    isIdleAgain = true;
    if (isSendingMissed) return;
    isSendingMissed = true;
    const { up } = replication.internalReplicationState!.events.active;
    try {
      while (isIdleAgain && !signal.aborted) {
        isIdleAgain = false;
        const missed = await findUnpushed();
        // If RxDB has been at work meanwhile, they may be what it's pushing. It
        // is idle again after that, so this looks again.
        if (signal.aborted || isIdleAgain || up.getValue()) continue;
        if (!missed.length) {
          hasSentAll = true;
          finishFirstPush();
          noteSynced();
          continue;
        }
        await Promise.all(missed.map(({ id }) => touch(id)));
        // RxDB can drop these too, if it resyncs just now.
        await wait(retryTime, signal);
        // It can still be pushing them, for as long as the device is offline.
        isIdleAgain = !up.getValue();
      }
    } finally {
      isSendingMissed = false;
    }
  }

  /**
   * Reports that the storage works again, once it does in both directions. A
   * pull alone doesn't show that: the storage may have no room for the note of
   * what was pushed, and that would be tried again without waiting longer.
   */
  function noteSynced() {
    if (failure || !hasPulled || !hasSentAll) return;
    reportSuccess("storage");
    onSynced();
  }

  /** The rows of `sent` whose id is `prefix` and more. */
  const sentVersions = (prefix: string) =>
    // ";" comes right after ":".
    read(
      db.sent.find({
        selector: { id: { $gt: `${prefix}:`, $lt: `${prefix};` } },
      })
    );

  /** Forgets which versions were sent, if the entry is synced. */
  async function forgetSentVersions(id: string) {
    if (!withSentVersions.has(id)) return;
    // Read before the entry: an edit made after it's found to be synced can
    // only have added versions that aren't among these.
    const versions = await sentVersions(id);
    const doc = await read(db.entries.findOne(id));
    if (doc?.dirty) return;
    withSentVersions.delete(id);
    await db.sent.bulkRemove(versions);
  }

  // ---- Pull ----

  /**
   * RxDB asks for the next page while it's still storing this one. If storing
   * this one failed and the next didn't, it would never ask for this one again.
   * So it gets one page each time that it pulls, and then pulls again.
   */
  async function pull(checkpoint: Checkpoint | undefined, pageSize: number) {
    if (pulled !== "nothing") return { documents: [], checkpoint };
    await mayPull;

    for (;;) {
      // RxDB would skip an entry that it couldn't note as pushed.
      if (failure) return { documents: [], checkpoint };
      const startedAt = ++clock;
      const page = await fetchPage(checkpoint?.seq ?? 0, pageSize);
      // The page may have an entry as it was just pushed. RxDB would skip it,
      // because it hasn't noted yet that the push succeeded, and the entry
      // would stay dirty for ever. Or it has the version from before the push,
      // which RxDB would put back. So this page is asked for again.
      const isOutdated = () =>
        page.entries.some(({ id }) => (pushedAt.get(id) ?? 0) > startedAt);

      if (!isOutdated()) {
        await noteStoredEntries(page.entries.map(({ id }) => id));
        // A refused entry isn't pushed, so the server can't report a conflict
        // with it. If it changed elsewhere, push() reports one instead.
        for (const entry of page.entries) {
          if (await refusals.noteChange(entry)) await touch(entry.id);
        }
        await keepNewerTexts(page.entries);
      }
      // Again, and last, because that took a while.
      if (!isOutdated()) {
        pulled = page.isLast ? "the last page" : "a full page";
        return {
          documents: page.entries.map(stored),
          checkpoint: { seq: page.checkpoint },
        };
      }
      await untilEnding(pushesAreNoted);
    }
  }

  /** A full page for RxDB, unless there are no more entries. */
  async function fetchPage(after: number, pageSize: number) {
    const entries: SyncEntry[] = [];
    let checkpoint = after;
    let isLast = false;
    while (!isLast && entries.length < pageSize) {
      // Never more than RxDB asked for, as the server's pages can be any size.
      const limit = Math.min(SERVER_PULL_PAGE, pageSize - entries.length);
      const page = await callServer(() =>
        api.pull({ after: checkpoint, limit }, { signal })
      );
      // Before anything of it is stored. After a password change it has to be
      // pulled again with the new key. It can also be another account's, if
      // someone else has signed in in another tab: then neither its entries nor
      // its checkpoint may get into this database.
      const salt = currentSalt();
      if (!salt || page.salt !== salt) throw staleKey();
      entries.push(...page.entries);
      ({ checkpoint, isLast } = page);
    }
    return { entries, checkpoint, isLast };
  }

  /**
   * Sets aside the texts on this device that the server had, and lost when its
   * database was restored from a backup. RxDB would replace them with the older
   * ones, and no other device may have them. The server's `version` of an entry
   * goes up with each write, so otherwise a new text comes with a higher one.
   */
  async function keepNewerTexts(entries: SyncEntry[]) {
    const docs = await read(db.entries.findByIds(entries.map(({ id }) => id)));
    for (const { id, contentId, version, status } of entries) {
      const mine = docs.get(id)?.toMutableJSON();
      // An edit that wasn't sent yet is dealt with as a conflict.
      if (!mine?.ciphertext || mine.dirty) continue;
      if (mine.contentId === contentId || version > mine.version) continue;
      const reason = status === "DELETED" ? "deleted" : "edited";
      await keepSetAside(db, mine, reason);
    }
  }

  /**
   * RxDB stores a page, and then notes that the server has those entries. If
   * the tab was closed in between, it takes them for entries made here, and
   * would never replace them. Pushing one, which sends nothing because it isn't
   * dirty, makes it note that.
   */
  async function noteStoredEntries(ids: string[]) {
    const docs = await read(db.entries.findByIds(ids));
    const noted = await getAssumedMasterState(
      replication.internalReplicationState!,
      [...docs.keys()]
    );
    const missed = [...docs.values()].filter(
      ({ id, dirty }) => !dirty && !noted[id]
    );
    if (!missed.length) return;
    await Promise.all(missed.map(({ id }) => touch(id)));
    await untilEnding(pushesAreNoted);
  }

  // ---- Push ----

  async function push(rows: RxReplicationWriteToMasterRow<LocalEntry>[]) {
    const salt = currentSalt();
    if (!salt) throw staleKey();

    const conflicts: SyncEntry[] = [];
    const outgoing: Outgoing[] = [];
    for (const { newDocumentState: entry, assumedMasterState } of rows) {
      const { id } = entry;
      // The server's own version, such as after a conflict that it won.
      if (!entry.dirty) {
        await refusals.remove(id);
        await forgetSentVersions(id);
        continue;
      }
      pushedAt.set(id, Infinity);
      // RxDB repeats what it couldn't note, along with what comes after it.
      if (failure && taken.get(id) === writeId(entry)) continue;
      const refusal = refusals.get(id);
      if (refusal?.server && assumedMasterState?.dirty !== false) {
        conflicts.push(refusal.server);
      } else {
        outgoing.push({ entry, base: refusals.baseOf(id, assumedMasterState) });
      }
    }

    for (const part of inParts(outgoing)) {
      conflicts.push(...(await sendPart(part, salt)));
    }
    return conflicts.map(stored);
  }

  /** Sends rows in one message, and returns the conflicts. */
  async function sendPart(part: Outgoing[], salt: string) {
    let rows: PushRow[] = [];
    const givenUp: SyncEntry[] = [];
    for (const row of part) {
      const { entry, base } = row;
      if (await isGivenUp(db, entry, base)) {
        givenUp.push(await fetchServerVersion(entry, salt));
        continue;
      }
      const prepared = await toPushRow(row, salt);
      if (typeof prepared !== "string") rows.push(prepared);
      else await refusals.add({ id: entry.id, reason: prepared, base });
    }

    await db.sent.bulkUpsert(rows.map(({ entry }) => ({ id: sentId(entry) })));
    rows.forEach(({ entry }) => withSentVersions.add(entry.id));

    // The server saves nothing if it refuses one, so the rest is sent again.
    while (rows.length) {
      try {
        const { conflicts } = await callServer(() =>
          api.push({ salt, rows }, { signal })
        );
        const conflicting = new Set(conflicts.map(({ id }) => id));
        for (const { entry } of rows) {
          // resolve() still needs the base of one that conflicts.
          if (conflicting.has(entry.id)) continue;
          taken.set(entry.id, writeId(entry));
          await refusals.remove(entry.id);
        }
        return [...givenUp, ...conflicts];
      } catch (error) {
        if (isStaleKey(error)) throw staleKey();
        const refused = refusedIn(error, rows);
        if (!refused.size) throw error;
        for (const { entry, base } of rows) {
          const reason = refused.get(entry.id);
          if (reason) await refusals.add({ id: entry.id, reason, base });
        }
        rows = rows.filter(({ entry }) => !refused.has(entry.id));
      }
    }
    return givenUp;
  }

  /**
   * The server's version of an entry, or a deleted one if it has none. It's
   * asked for with a row that can't be saved: it's based on no version, so it
   * conflicts with any that is there, and without text it can't become a new
   * entry.
   */
  async function fetchServerVersion(
    { dirty, ...entry }: LocalEntry,
    salt: string
  ): Promise<SyncEntry> {
    const noText = { ciphertext: null, iv: null };
    const { _deleted, ...fields } = entry as typeof entry & {
      _deleted?: boolean;
    };
    const row: PushRow = {
      entry: {
        ...fields,
        ...noText,
        contentId: crypto.randomUUID(),
        status: "ACTIVE",
        salt,
      },
      base: null,
    };
    try {
      const { conflicts } = await callServer(() =>
        api.push({ salt, rows: [row] }, { signal })
      );
      if (conflicts.length) return conflicts[0];
      throw new Error("The server didn't say which version it has");
    } catch (error) {
      if (isStaleKey(error)) throw staleKey();
      if (!refusedIn(error, [row]).size) throw error;
      return { ...fields, ...noText, status: "DELETED", prompt: null };
    }
  }

  // ---- Conflicts ----

  // Set here and not when the database is opened, because the answers depend on
  // what this replication has been doing.
  db.entries.conflictHandler = {
    isEqual(a, b, context) {
      // `a` is what RxDB takes the server's version to be, and `b` is this
      // device's. For a refused entry it takes them to be the same.
      const refusal = refusals.get(b.id);
      // It would replace the refused version with the one that was pulled.
      if (context === "downstream-check-if-equal-0" && refusal) {
        if (a.dirty && b.dirty) return false;
      }
      // It wouldn't push the entry.
      if (context === "upstream-check-if-equal" && refusal?.retry) return false;
      return sameVersion(a, b, context);
    },
    resolve: (conflict) => track(resolve(conflict)),
  };

  async function resolve({
    newDocumentState: mine,
    realMasterState: server,
    assumedMasterState,
  }: RxConflictHandlerInput<LocalEntry>) {
    const base = refusals.baseOf(mine.id, assumedMasterState);
    // A copy of mine is kept already, or the user doesn't want it.
    if (await isGivenUp(db, mine, base)) return server;
    const versions = await sentVersions(`${server.id}:${server.contentId}`);
    const sentThis = versions.some(({ id }) => id === sentId(server));
    const { entry, setAside } = resolveConflict({
      mine,
      server,
      base,
      sent: sentThis
        ? "this version"
        : versions.length
          ? "this text"
          : "nothing",
    });
    if (setAside) {
      // Before RxDB replaces it. This can run again for the same version.
      const reason = server.status === "DELETED" ? "deleted" : "edited";
      await keepSetAside(db, setAside, reason);
    }
    return {
      ...entry,
      _deleted: entry.status === "DELETED" && !entry.dirty,
    };
  }

  // ---- Running it ----

  // Kept, because a database that closes no longer has it.
  const { entries } = db;
  const replication = replicateRxCollection<LocalEntry, Checkpoint>({
    replicationIdentifier: "server",
    collection: entries,
    pull: {
      batchSize: PULL_PAGE,
      handler: retrying("pull", pull, (checkpoint) => ({
        documents: [],
        checkpoint,
      })),
      // After a failure they would keep RxDB from ever being idle. The next
      // start pulls anyway.
      stream$: resyncs.pipe(filter(() => !failure)),
    },
    push: {
      batchSize: PUSH_ROWS,
      handler: retrying("push", push, () => {
        // RxDB would take these entries as sent, unless it's canceled.
        cancelNow();
        return [];
      }),
    },
    // start() does this, because `refused` has to be read in between.
    autoStart: false,
    // Otherwise a tab also syncs whenever it's visible, whichever one leads.
    toggleOnDocumentVisible: false,
  });

  replication.error$.subscribe((error) => {
    const { code, parameters } = error as Partial<RxError>;
    // start() throws it too.
    if (code === "RC_START") return;
    // Another write came first, and RxDB deals with that.
    if (parameters?.writeError?.status === 409) return;
    // RxDB would try again only at the next change or resync. A push that it
    // couldn't note is itself followed by one, as the server says that something
    // changed, so it would push over and over. A new start waits longer each
    // time, and misses nothing: it looks for changes on both sides.
    failOnceSent(error);
  });
  replication.received$.subscribe(({ id }) => {
    track(forgetSentVersions(id)).catch(() => {});
  });

  /** Resolves when RxDB has nothing left to push, nor to note about it. */
  function pushesAreNoted() {
    const { up } = replication.internalReplicationState!.events.active;
    return firstValueFrom(up.pipe(filter((isActive) => !isActive)));
  }

  async function start() {
    // Here, because replicateRxCollection() adds the plugin for it.
    await untilEnding(() => db.waitForLeadership());
    onLeading();
    // Only now that this tab leads: the one that was syncing until now may have
    // written some.
    for (const row of await read(db.sent.find())) {
      withSentVersions.add(row.id.split(":")[0]);
    }
    for (const { id, retry } of await refusals.load()) {
      if (signal.aborted) return;
      if (retry) await touch(id);
    }
    if (signal.aborted) return;
    await replication.start();

    const internal = replication.internalReplicationState;
    // It was canceled first.
    if (!internal) return;
    watchQueues(internal, { onFailure: fail, onLostCheckpoint: failOnceSent });
    const { active } = internal.events;
    active.up.subscribe((isActive) => {
      if (isActive) {
        hasSentAll = false;
        return;
      }
      const now = ++clock;
      for (const [id, time] of pushedAt) {
        if (time === Infinity) pushedAt.set(id, now);
      }
      // Until its first sync is done, RxDB can drop any change.
      if (signal.aborted || !internal.firstSyncDone.up.getValue()) return;
      track(sendMissed()).catch(fail);
    });
    active.down.subscribe((isActive) => {
      if (isActive || signal.aborted) return;
      const result = pulled;
      pulled = "nothing";
      if (result === "nothing") return;
      // What was pulled is stored.
      hasPulled = true;
      noteSynced();
      if (result === "a full page") return resyncs.next("RESYNC");
      onLastPage();
    });
  }

  function noteFailure(error: unknown) {
    if (failure || signal.aborted) return;
    failure = { error };
    reportFailure("storage", storageError(error));
  }

  /**
   * Ends this because of a failure, once RxDB has sent the other edits too. Each
   * start would otherwise only get as far as the same one. It doesn't wait for
   * ever, because the device can be offline.
   */
  function failOnceSent(error: unknown) {
    if (failure || signal.aborted) return;
    noteFailure(error);
    Promise.race([pushesAreNoted(), wait(MAX_RETRY_TIME, signal)]).then(() =>
      fail(error)
    );
  }

  /** Ends this at once because of a failure that RxDB doesn't recover from. */
  function fail(error: unknown) {
    noteFailure(error);
    ending.abort();
    // Or RxDB goes on as if there were no checkpoint.
    cancelNow();
  }

  /**
   * Keeps RxDB from noting anything more. Its own cancel() does that later, and
   * finish() calls it.
   */
  function cancelNow() {
    const internal = replication.internalReplicationState;
    if (!internal || internal.events.canceled.getValue()) return;
    // What waits for the push to finish has to be let go first, because it
    // can't be canceled.
    internal.events.active.up.next(false);
    void cancelRxStorageReplication(internal);
  }

  /** Returns the error for a handler to throw, as it can't go on. */
  function staleKey() {
    onStaleKey();
    return new Error("The key isn't the server's");
  }

  async function finish() {
    // A paused replication finishes what it's writing, but asks for no more.
    await replication.pause();
    const queues = replication.internalReplicationState?.streamQueue;
    let up, down;
    while (queues && (up !== queues.up || down !== queues.down)) {
      ({ up, down } = queues);
      await Promise.all([up, down]);
    }
    // It has stopped even if closing its storage fails.
    await replication.cancel().catch(() => {});
    // After a failure, RxDB's queues don't include everything.
    while (pending.size) await Promise.all(pending);
    const { pendingWrites } =
      entries.storageInstance as WrappedRxStorageInstance<LocalEntry, any, any>;
    await Promise.allSettled(pendingWrites ?? []);
  }

  const end = () => ending.abort();
  stopSignal.addEventListener("abort", end);
  if (stopSignal.aborted) end();
  try {
    await start();
    await aborted(signal);
  } catch (error) {
    fail(error);
  }
  await finish();
  stopSignal.removeEventListener("abort", end);
  if (failure) throw failure.error;
}

/**
 * Calls a handler when reading or writing something fails that RxDB does in one
 * of its queues. RxDB doesn't handle that: the queue would stay rejected, and
 * nothing be synced any more, without an error. This keeps each queue from
 * rejecting, so the handlers have to end the replication. After a lost
 * checkpoint RxDB goes on as if there were none.
 */
function watchQueues(
  state: RxStorageInstanceReplicationState<any>,
  handlers: Record<
    "onFailure" | "onLostCheckpoint",
    (error: unknown) => void
  >
) {
  function watch<Name extends string>(
    queues: Record<Name, Promise<any>>,
    name: Name,
    onFailure: (error: unknown) => void
  ) {
    let queue = queues[name].catch(onFailure);
    // RxDB assigns a new promise for each task that it adds.
    Object.defineProperty(queues, name, {
      get: () => queue,
      set: (next: Promise<any>) => (queue = next.catch(onFailure)),
    });
  }
  const { onFailure, onLostCheckpoint } = handlers;
  watch(state.streamQueue, "up", onFailure);
  watch(state.streamQueue, "down", onFailure);
  watch(
    state as { checkpointQueue: Promise<any> },
    "checkpointQueue",
    onLostCheckpoint
  );
}

/** Does some work, but waits for it no longer than until the signal aborts. */
function unlessAborted<T>(signal: AbortSignal, work: () => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error("The replication has stopped"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

/** Waits for a time, or until the signal aborts or `endWait` emits. */
function wait(time: number, signal: AbortSignal, endWait?: Subject<void>) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      subscription?.unsubscribe();
      resolve();
    };
    const timer = setTimeout(finish, time);
    const subscription = endWait?.subscribe(finish);
    signal.addEventListener("abort", finish);
    if (signal.aborted) finish();
  });
}

const isRxError = (error: unknown): error is RxError =>
  !!(error as Partial<RxError> | undefined)?.rxdb;

/** An error to report, without RxDB's message, which can have entries in it. */
const storageError = (error: unknown) =>
  new Error(
    `Storing entries failed: ${
      isRxError(error) ? error.code : (error as Partial<Error>)?.name
    }`
  );

/** Splits rows so that each part fits in a message. */
function inParts(rows: Outgoing[]) {
  const parts: Outgoing[][] = [];
  let length = 0;
  for (const row of rows) {
    const rowLength = row.entry.ciphertext?.length ?? 0;
    if (!parts.length || length + rowLength > MAX_PUSH_LENGTH) {
      parts.push([]);
      length = 0;
    }
    parts[parts.length - 1].push(row);
    length += rowLength;
  }
  return parts;
}

/**
 * The row to send, with its text encrypted with the current key, or the reason
 * why it can't be sent.
 */
async function toPushRow(
  { entry, base }: Outgoing,
  salt: string
): Promise<PushRow | RefusalReason> {
  const { dirty, _deleted, ...fields } = entry as Stored;
  type Text = Pick<SyncEntry, "ciphertext" | "iv">;
  const row = (changes: Text & Partial<SyncEntry>) => ({
    entry: { ...fields, ...changes, salt },
    base,
  });
  const noText = { ciphertext: null, iv: null };

  if (entry.status === "DELETED") return row({ ...noText, prompt: null });
  // The server keeps the text it has. It can't be sent as it is, because it may
  // be encrypted with an earlier key, perhaps one this device doesn't have.
  if (entry.contentId === base?.contentId) return row(noText);

  const { ciphertext, iv } = entry;
  // The server refuses it, and says which entry it was.
  if (!ciphertext || !iv) return row(noText);
  // It would only be refused, or, over 100 MiB, close the connection each time.
  if (Buffer.byteLength(ciphertext, "base64") > MAX_CIPHERTEXT_BYTES) {
    return "TOO_LARGE";
  }
  try {
    const text = await reencryptEntry({ ciphertext, iv, salt: entry.salt });
    if (text.salt !== salt) throw new KeyChangedError();
    return row({ ciphertext: text.ciphertext, iv: text.iv });
  } catch (error) {
    if (isUndecryptable(error)) return "UNKNOWN_KEY";
    throw error;
  }
}

class KeyChangedError extends Error {
  constructor() {
    super("The key changed during a push");
  }
}

// WebCrypto throws an OperationError if the key isn't the right one.
const isUndecryptable = (error: unknown) =>
  error instanceof UnknownKeyError ||
  (error instanceof Error && error.name === "OperationError");

const errorData = (error: unknown) =>
  (error instanceof ORPCError ? error.data : undefined) as
    | {
        reason?: string;
        id?: string;
        issues?: { path?: (PropertyKey | { key: PropertyKey })[] }[];
      }
    | undefined;

const isStaleKey = (error: unknown) => errorData(error)?.reason === "STALE_KEY";

/** The entries that the server's error is about, with the reason for each. */
function refusedIn(error: unknown, rows: PushRow[]) {
  const refused = new Map<string, RefusalReason>();
  const data = errorData(error);

  const named = rows.find(({ entry }) => entry.id === data?.id);
  if (named) {
    refused.set(named.entry.id, reasonOf(error as ORPCError<any, any>));
  }

  // Input that doesn't validate is reported by its place: ["rows", 3, "entry"].
  for (const { path } of data?.issues ?? []) {
    const [list, index] = (path ?? []).map((segment) =>
      typeof segment === "object" ? segment.key : segment
    );
    const row = list === "rows" ? rows[Number(index)] : undefined;
    if (row) refused.set(row.entry.id, "BAD_REQUEST");
  }
  return refused;
}

function reasonOf({ code, data }: ORPCError<any, any>): RefusalReason {
  if (data.reason === "TOO_LARGE") return "TOO_LARGE";
  return code === "NOT_FOUND" ? "NOT_FOUND" : "BAD_REQUEST";
}
