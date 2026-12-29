// The encrypted entries on this device, in one RxDB database per account.
// It holds ciphertext and metadata only, never plaintext.
import type { PushRow, SyncEntry } from "common/sync/schemas.ts";
import {
  createRxDatabase,
  type RxCollection,
  type RxDatabase,
  type RxJsonSchema,
  type RxQuery,
} from "rxdb/plugins/core";
import { getRxStorageDexie } from "rxdb/plugins/storage-dexie";

/**
 * An entry as this device has it. `dirty` means it has changes that the server
 * hasn't confirmed: every local write has to set it, or it isn't sent.
 *
 * An entry deleted here keeps its row, with the status `DELETED`, until the
 * server confirms that. Only then is it removed from `entries`.
 */
export type LocalEntry = SyncEntry & { dirty: boolean };

/**
 * Why a version was set aside: what happened to the entry elsewhere, or
 * `locked`, if the user doesn't have the earlier password that it needs.
 */
export type SetAsideReason = "edited" | "deleted" | "locked";

/** A version of an entry that lost a conflict, kept for the user to review. */
export interface SetAsideEntry {
  id: string;
  entryId: string;
  entry: LocalEntry;
  /**
   * `discarded` means that the user doesn't want the version, but that the
   * entry on this device still has its text, which the server's version is to
   * replace. The row has no text any more, isn't shown, and goes after that.
   */
  reason: SetAsideReason | "discarded";
  createdAt: string;
}

/** A version of an entry that was sent and that may be on the server. */
export interface SentVersion {
  /** `<entry id>:<contentId>:<status>` */
  id: string;
}

export type RefusalReason =
  /** The text is over the size that the server takes. */
  | "TOO_LARGE"
  /** The server found something wrong with the entry. */
  | "BAD_REQUEST"
  /** The entry's id belongs to someone else. */
  | "NOT_FOUND"
  /** This device can't decrypt the entry, so it can't use the current key. */
  | "UNKNOWN_KEY";

/** Something that this device has done for the account. */
export interface Marker {
  /** `loaded`: it has had every entry that was on the server. */
  id: "loaded";
}

/** An entry whose last edit can't be synced. It stays `dirty` in `entries`. */
export interface RefusedEntry {
  id: string;
  reason: RefusalReason;
  /** The version that the server really had when it was refused. */
  base: PushRow["base"];
  /** The server's version, if that has changed since. */
  server: SyncEntry | null;
  /**
   * The user has entered the password that it needs, or has given it up. The
   * tab that syncs then tries it again.
   */
  isAnswered?: boolean;
}

export type JournalDatabase = RxDatabase<{
  entries: RxCollection<LocalEntry>;
  setAside: RxCollection<SetAsideEntry>;
  sent: RxCollection<SentVersion>;
  refused: RxCollection<RefusedEntry>;
  markers: RxCollection<Marker>;
}>;

const text = { type: "string" } as const;
const nullableText = { type: ["string", "null"] };
const nullableObject = { type: ["object", "null"], additionalProperties: true };
const primaryKey = { type: "string", maxLength: 200 } as const;

const entrySchema = {
  version: 0,
  primaryKey: "id",
  type: "object",
  properties: {
    id: { type: "string", maxLength: 24 },
    contentId: text,
    status: text,
    ciphertext: nullableText,
    iv: nullableText,
    salt: text,
    prompt: nullableObject,
    version: { type: "number" },
    trashedAt: nullableText,
    createdAt: text,
    updatedAt: text,
    dirty: { type: "boolean" },
  },
  required: ["id", "contentId", "status", "salt", "version", "dirty"],
} as RxJsonSchema<LocalEntry>;

const setAsideSchema = {
  version: 0,
  primaryKey: "id",
  type: "object",
  properties: {
    id: primaryKey,
    entryId: text,
    entry: { type: "object", additionalProperties: true },
    reason: text,
    createdAt: text,
  },
  required: ["id", "entryId", "entry", "reason", "createdAt"],
} as RxJsonSchema<SetAsideEntry>;

const sentSchema: RxJsonSchema<SentVersion> = {
  version: 0,
  primaryKey: "id",
  type: "object",
  properties: { id: primaryKey },
  required: ["id"],
};

const markerSchema: RxJsonSchema<Marker> = {
  version: 0,
  primaryKey: "id",
  type: "object",
  properties: { id: primaryKey },
  required: ["id"],
};

const refusedSchema = {
  version: 0,
  primaryKey: "id",
  type: "object",
  properties: {
    id: { type: "string", maxLength: 24 },
    reason: text,
    base: nullableObject,
    server: nullableObject,
    isAnswered: { type: "boolean" },
  },
  required: ["id", "reason"],
} as RxJsonSchema<RefusedEntry>;

const databaseName = (userId: string) => `journal-${userId}`;

/**
 * The ids of the accounts that have a database on this device.
 *
 * @throws If the browser can't tell, as some older ones.
 */
export async function listAccounts() {
  const ids = new Set<string>();
  for (const { name } of await indexedDB.databases()) {
    // RxDB has a database for each collection, named after both.
    const [, id] = name?.match(/^rxdb-dexie-journal-([^-]+)--/) ?? [];
    if (id) ids.add(id);
  }
  return [...ids];
}

/**
 * Opens the account's database, creating it if there is none. One that this tab
 * already has open is closed.
 *
 * @throws If the browser can't open it. Calling this again can work.
 */
export async function openDatabase(userId: string): Promise<JournalDatabase> {
  const db: JournalDatabase = await createRxDatabase({
    name: databaseName(userId),
    storage: getRxStorageDexie(),
    closeDuplicates: true,
  });
  try {
    await openCollections(db);
  } catch (error) {
    await closeAfterFailure(db);
    throw error;
  }
  return db;
}

/**
 * Closes a database of which a part couldn't be opened. RxDB's `close` fails at
 * that part. It has begun to close the other collections by then, but leaves
 * its own connection (`internalStore`) open. RxDB would use that one again for
 * every later opening, also once the browser has closed it, and they would all
 * fail until the page is reloaded.
 */
async function closeAfterFailure(db: JournalDatabase) {
  try {
    await db.close();
  } catch {
    // This fails too if it's the part that couldn't be opened.
    await db.internalStore.close().catch(() => {});
  }
}

async function openCollections(db: JournalDatabase) {
  const collections = await db.addCollections({
    entries: { schema: entrySchema },
    setAside: { schema: setAsideSchema },
    sent: { schema: sentSchema },
    refused: { schema: refusedSchema },
    markers: { schema: markerSchema },
  });
  // RxDB doesn't wait until the browser has opened them. One that it couldn't
  // open would go on failing, so this has to fail instead.
  for (const { storageInstance } of Object.values(collections)) {
    await storageInstance.findDocumentsById([], false);
  }
  // RxDB only marks what is removed. Rows of `sent` come and go with every
  // save, and the others hold whole entries.
  for (const collection of [db.setAside, db.sent, db.refused]) {
    await collection.storageInstance.cleanup(0);
  }
}

/**
 * Runs a query, such as `read(db.entries.findOne(id))`. RxDB reuses its
 * queries, and one that failed once would fail for ever if this didn't reset
 * it.
 */
export async function read<Result>(
  query: RxQuery<any, Result>
): Promise<Result> {
  try {
    return (await query.exec()) as Result;
  } catch (error) {
    query._ensureEqualQueue = Promise.resolve(false);
    throw error;
  }
}

/**
 * Deletes everything stored for the account, unsynced edits included, and
 * closes the database in every tab that has it open.
 */
export async function removeDatabase(userId: string) {
  const db = await openDatabase(userId);
  await db.remove();
}
