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
  getAssumedMasterState,
  type RxConflictHandlerInput,
  type RxError,
  type RxReplicationWriteToMasterRow,
  type RxTypeError,
  type WithDeleted,
} from "rxdb/plugins/core";
import { replicateRxCollection } from "rxdb/plugins/replication";
import { Subject } from "rxjs";
import {
  currentSalt,
  reencryptEntry,
  UnknownKeyError,
} from "src/services/keyring";
import type { AppRouter } from "trpc-server/src/router";
import { resolveConflict, sameVersion } from "./conflicts";
import type {
  JournalDatabase,
  LocalEntry,
  RefusalReason,
  RefusedEntry,
} from "./database";

/** The procedures of `rpc.sync` that the replication calls. */
export type SyncApi = Pick<
  RouterClient<AppRouter>["sync"],
  "pull" | "push" | "changes"
>;

export interface ReplicationEvents {
  /**
   * The current key isn't the one the server's entries are encrypted with. The
   * replication has stopped, and has to be started again once there is a key.
   */
  staleKey(): void;
  /** Syncing failed and is being retried, or, with null, works again. */
  error(error: unknown | null): void;
}

export interface Replication {
  /** Pulls and pushes now. Changes on either side do this by themselves. */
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
// The entries can be 16 MiB each, so the server is asked for fewer at a time.
const SERVER_PULL_PAGE = 20;
// The most rows that the server takes.
const PUSH_ROWS = 20;
// Well under the 100 MiB at which the server closes the connection.
const MAX_PUSH_LENGTH = 32_000_000;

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
  const failing = new Set<Part>();
  /** Writes of ours that RxDB doesn't wait for. */
  const pendingWrites = new Set<Promise<unknown>>();
  let stoppedByCaller = false;
  let stopped: Promise<void> | undefined;
  let pulledStaleKey = false;
  // What has come of the pull that RxDB is doing.
  let pulled: "nothing" | "a full page" | "the last page" = "nothing";
  let storageFailed = false;

  // The rows of `refused`, with whether to try the entry again. In memory too,
  // because RxDB doesn't wait for the answer when it compares versions.
  const refusals = new Map<string, RefusedEntry & { retry: boolean }>();
  // Ids of entries that have rows in `sent`.
  const withSentVersions = new Set<string>();

  // When each entry was last pushed, by a clock that ticks with each pull and
  // push. Until RxDB has noted the result of a push, that is Infinity.
  let clock = 0;
  const pushedAt = new Map<string, number>();

  /** Waits for something, but no longer than until the replication stops. */
  function untilStopped<T>(work: Promise<T>) {
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(new Error("The replication has stopped"));
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      work
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", stop));
    });
  }

  function waitToRetry() {
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, retryTime);
      signal.addEventListener("abort", finish);
      if (signal.aborted) finish();
    });
  }

  function reportSuccess(part: Part) {
    if (signal.aborted || !failing.delete(part)) return;
    if (!failing.size) on.error(null);
  }

  function reportFailure(part: Part, error: unknown) {
    if (signal.aborted) return;
    failing.add(part);
    on.error(error);
  }

  /** Reports how a handler does. RxDB calls it again after it throws. */
  function reporting<Args extends unknown[], Result>(
    part: Part,
    handler: (...args: Args) => Promise<Result>
  ) {
    return async (...args: Args) => {
      try {
        const result = await handler(...args);
        reportSuccess(part);
        return result;
      } catch (error) {
        reportFailure(part, error);
        // Here and not in RxDB, whose wait can't be ended by stopping.
        await waitToRetry();
        throw error;
      }
    };
  }

  /**
   * The version that the server had when this device changed the entry. RxDB
   * assumes that the server has whatever was pushed, so after a refusal it's
   * wrong, until a version from the server, which is never dirty, is stored.
   */
  function baseOf(id: string, assumed?: LocalEntry): PushRow["base"] {
    const refusal = refusals.get(id);
    if (refusal && assumed?.dirty !== false) return refusal.base;
    return assumed
      ? { contentId: assumed.contentId, status: assumed.status }
      : null;
  }

  async function saveRefusal(refusal: RefusedEntry, { retry = false } = {}) {
    await db.refused.upsert(refusal);
    refusals.set(refusal.id, { ...refusal, retry });
  }

  async function removeRefusal(id: string) {
    if (!refusals.has(id)) return;
    await db.refused.findOne(id).remove();
    refusals.delete(id);
  }

  /** Writes the entry again, unchanged, for RxDB to consider pushing it. */
  async function touch(id: string) {
    const doc = await db.entries.findOne(id).exec();
    await doc?.incrementalModify((entry) => entry);
  }

  /** Forgets which versions were sent, if the entry is synced. */
  async function forgetSentVersions(id: string) {
    if (!withSentVersions.has(id)) return;
    // Read before the entry: an edit made after it's found to be synced can
    // only have added versions that aren't among these.
    const versions = await db.sent
      .find({ selector: { id: { $gt: `${id}:`, $lt: `${id};` } } })
      .exec();
    const doc = await db.entries.findOne(id).exec();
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
    storageFailed = false;

    for (;;) {
      const startedAt = ++clock;
      const page = await fetchPage(checkpoint?.seq ?? 0, pageSize);
      if (page.entries.some(({ id }) => (pushedAt.get(id) ?? 0) > startedAt)) {
        // The page may have an entry as it was just pushed. RxDB would skip it,
        // because it hasn't noted yet that the push succeeded, and the entry
        // would stay dirty for ever. So this page is asked for again.
        await untilStopped(pushesAreNoted());
        continue;
      }

      await noteStoredEntries(page.entries.map(({ id }) => id));
      for (const entry of page.entries) await noteChangeOfRefused(entry);
      pulled = page.isLast ? "the last page" : "a full page";
      return {
        documents: page.entries.map(stored),
        checkpoint: { seq: page.checkpoint },
      };
    }
  }

  /** A full page for RxDB, unless there are no more entries. */
  async function fetchPage(after: number, pageSize: number) {
    const entries: SyncEntry[] = [];
    let checkpoint = after;
    let isLast = false;
    while (!isLast && entries.length < pageSize) {
      const page = await untilStopped(
        api.pull({ after: checkpoint, limit: SERVER_PULL_PAGE }, { signal })
      );
      entries.push(...page.entries);
      checkpoint = page.checkpoint;
      isLast = page.entries.length < SERVER_PULL_PAGE;
      if (page.salt !== currentSalt()) pulledStaleKey = true;
    }
    return { entries, checkpoint, isLast };
  }

  /**
   * RxDB stores a page, and then notes that the server has those entries. If
   * the tab was closed in between, it takes them for entries made here, and
   * would never replace them. Pushing one, which sends nothing because it isn't
   * dirty, makes it note that.
   */
  async function noteStoredEntries(ids: string[]) {
    const docs = await db.entries.findByIds(ids).exec();
    const noted = await getAssumedMasterState(
      replication.internalReplicationState!,
      [...docs.keys()]
    );
    const missed = [...docs.values()].filter(
      ({ id, dirty }) => !dirty && !noted[id]
    );
    if (!missed.length) return;
    await Promise.all(missed.map(({ id }) => touch(id)));
    await untilStopped(pushesAreNoted());
  }

  /**
   * A refused entry isn't pushed, so the server can't report a conflict with
   * it. If it changes elsewhere, that's found here, and handled as if a push
   * had found it.
   */
  async function noteChangeOfRefused(server: SyncEntry) {
    const refusal = refusals.get(server.id);
    if (!refusal) return;
    const { base } = refusal;
    if (base?.contentId === server.contentId && base.status === server.status) {
      return;
    }
    const { id, reason } = refusal;
    await saveRefusal({ id, reason, base, server }, { retry: true });
    await touch(id);
  }

  // ---- Push ----

  async function push(rows: RxReplicationWriteToMasterRow<LocalEntry>[]) {
    const salt = currentSalt();
    if (!salt) throw stopForStaleKey();

    const conflicts: SyncEntry[] = [];
    const outgoing: Outgoing[] = [];
    for (const { newDocumentState: entry, assumedMasterState } of rows) {
      const { id } = entry;
      // The server's own version, such as after a conflict that it won.
      if (!entry.dirty) {
        await removeRefusal(id);
        await forgetSentVersions(id);
        continue;
      }
      pushedAt.set(id, Infinity);
      const refusal = refusals.get(id);
      if (refusal?.server && assumedMasterState?.dirty !== false) {
        conflicts.push(refusal.server);
      } else {
        outgoing.push({ entry, base: baseOf(id, assumedMasterState) });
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
    for (const row of part) {
      const prepared = await toPushRow(row, salt);
      if (typeof prepared === "string") await refuse(row, prepared);
      else rows.push(prepared);
    }

    await db.sent.bulkUpsert(rows.map(({ entry }) => ({ id: sentId(entry) })));
    rows.forEach(({ entry }) => withSentVersions.add(entry.id));

    // The server saves nothing if it refuses one, so the rest is sent again.
    while (rows.length) {
      try {
        const { conflicts } = await untilStopped(api.push({ salt, rows }));
        const conflicting = new Set(conflicts.map(({ id }) => id));
        for (const { entry } of rows) {
          // resolve() still needs the base of one that conflicts.
          if (!conflicting.has(entry.id)) await removeRefusal(entry.id);
        }
        return conflicts;
      } catch (error) {
        if (isStaleKey(error)) throw stopForStaleKey();
        const refused = refusedIn(error, rows);
        if (!refused.size) throw error;
        for (const row of rows) {
          const reason = refused.get(row.entry.id);
          if (reason) await refuse(row, reason);
        }
        rows = rows.filter(({ entry }) => !refused.has(entry.id));
      }
    }
    return [];
  }

  /**
   * Notes that the entry can't be synced as it is. RxDB takes it as sent, so it
   * isn't tried again until it's edited.
   */
  async function refuse(
    { entry, base }: { entry: { id: string }; base: PushRow["base"] },
    reason: RefusalReason
  ) {
    await saveRefusal({ id: entry.id, reason, base, server: null });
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
    async resolve({
      newDocumentState: mine,
      realMasterState: server,
      assumedMasterState,
    }: RxConflictHandlerInput<LocalEntry>) {
      const { entry, setAside } = resolveConflict({
        mine,
        server,
        base: baseOf(mine.id, assumedMasterState),
        alreadySent: !!(await db.sent.findOne(sentId(server)).exec()),
      });
      if (setAside) {
        // Before RxDB replaces it, so that closing the tab can't lose it. This
        // can run again for the same version, which has the same id.
        const { _deleted, ...version } = setAside as Stored;
        await db.setAside.insertIfNotExists({
          id: `${version.id}:${version.contentId}`,
          entryId: version.id,
          entry: version,
          reason: server.status === "DELETED" ? "deleted" : "edited",
          createdAt: new Date().toISOString(),
        });
      }
      return {
        ...entry,
        _deleted: entry.status === "DELETED" && !entry.dirty,
      };
    },
  };

  // ---- Running it ----

  const replication = replicateRxCollection<LocalEntry, Checkpoint>({
    replicationIdentifier: "server",
    collection: db.entries,
    pull: {
      batchSize: PULL_PAGE,
      handler: reporting("pull", pull),
      stream$: resyncs,
    },
    push: { batchSize: PUSH_ROWS, handler: reporting("push", push) },
    // The handlers wait before they throw.
    retryTime: 1,
    // start() does this, because `refused` has to be read in between.
    autoStart: false,
    // Otherwise a tab also syncs whenever it's visible, whichever one leads.
    toggleOnDocumentVisible: false,
  });

  // Not always an RxDB error, whatever its type says.
  replication.error$.subscribe((error: Partial<RxError | RxTypeError>) => {
    // Those of the handlers have been reported.
    if (error.parameters?.direction) return;
    // Another write came first, and RxDB deals with that.
    if (error.parameters?.writeError?.status === 409) return;
    storageFailed = true;
    // Not the error itself, which can have entries in it.
    const cause = error.parameters ? error.code : error.name;
    reportFailure("storage", new Error(`Storing entries failed: ${cause}`));
    waitToRetry().then(() => resyncs.next("RESYNC"));
  });
  replication.received$.subscribe(({ id }) => {
    const write = forgetSentVersions(id).catch(() => {});
    pendingWrites.add(write);
    write.then(() => pendingWrites.delete(write));
  });
  // Also when the database is closed or removed, perhaps by another tab.
  replication.canceled$.subscribe((canceled) => canceled && stopping.abort());

  let finishFirstPull = () => {};
  const firstPull = new Promise<void>((resolve) => (finishFirstPull = resolve));

  /** Resolves when RxDB has noted the results of every push so far. */
  function pushesAreNoted() {
    return new Promise<void>((resolve) => {
      const { up } = replication.internalReplicationState!.events.active;
      const subscription = up.subscribe((active) => {
        if (active) return;
        resolve();
        // Not yet assigned if it isn't active to begin with.
        queueMicrotask(() => subscription.unsubscribe());
      });
    });
  }

  async function start() {
    for (const row of await untilStopped(db.sent.find().exec())) {
      withSentVersions.add(row.id.split(":")[0]);
    }
    await untilStopped(db.waitForLeadership());
    // Not before: the tab that was syncing until now may have written some.
    for (const row of await untilStopped(db.refused.find().exec())) {
      // Its key may have been added, or its conflict not dealt with yet.
      const retry = row.reason === "UNKNOWN_KEY" || row.server !== null;
      refusals.set(row.id, { ...row.toMutableJSON(), retry });
      if (retry) await touch(row.id);
    }
    if (signal.aborted) return;
    await replication.start();

    const { active } = replication.internalReplicationState!.events;
    active.up.subscribe((isActive) => {
      if (isActive) return;
      const now = ++clock;
      for (const [id, time] of pushedAt) {
        if (time === Infinity) pushedAt.set(id, now);
      }
    });
    active.down.subscribe((isActive) => {
      if (isActive || signal.aborted) return;
      const result = pulled;
      pulled = "nothing";
      if (result === "nothing" || storageFailed) return;
      // What was pulled is stored.
      reportSuccess("storage");
      if (result === "a full page") return resyncs.next("RESYNC");
      finishFirstPull();
      if (pulledStaleKey) stopForStaleKey();
    });
    await watchForChanges();
  }

  /** Pulls each time the server says that something changed. */
  async function watchForChanges() {
    while (!signal.aborted) {
      try {
        const changes = await untilStopped(api.changes(undefined, { signal }));
        // The first one comes as soon as the server is watching.
        while (!(await untilStopped(changes.next())).done) {
          reportSuccess("changes");
          resyncs.next("RESYNC");
        }
      } catch (error) {
        reportFailure("changes", error);
      }
      await waitToRetry();
    }
  }

  function stop() {
    stopped ??= (async () => {
      stopping.abort();
      // A paused replication finishes what it's writing, but asks for no more.
      await replication.pause();
      const queues = replication.internalReplicationState?.streamQueue;
      let up, down;
      while (queues && (up !== queues.up || down !== queues.down)) {
        ({ up, down } = queues);
        await Promise.allSettled([up, down]);
      }
      await replication.cancel();
      await Promise.all(pendingWrites);
    })();
    return stopped;
  }

  /** Returns the error for a handler to throw, as it can't go on. */
  function stopForStaleKey() {
    if (!stopped) {
      stop().then(() => {
        if (!stoppedByCaller) on.staleKey();
      });
    }
    return new Error("The key isn't the server's");
  }

  start().catch((error) => reportFailure("storage", error));

  return {
    resync: () => resyncs.next("RESYNC"),
    firstPull,
    stop() {
      stoppedByCaller = true;
      return stop();
    },
  };
}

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
    if (text.salt !== salt) throw new Error("The key changed during a push");
    return row({ ciphertext: text.ciphertext, iv: text.iv });
  } catch (error) {
    if (isUndecryptable(error)) return "UNKNOWN_KEY";
    throw error;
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
