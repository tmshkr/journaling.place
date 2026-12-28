// What the tests of the replication share. Each one starts with a new server
// and a new account, whose entries are encrypted with `key`.
//
// The test file has to import "fake-indexeddb/auto" first, and to mock
// `../localForage` with `./memoryStorage`.
import type { SyncEntry } from "common/sync/schemas.ts";
import { RxStorageInstanceDexie } from "rxdb/plugins/storage-dexie";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { deriveKey, encrypt } from "../cipher";
import * as keyring from "../keyring";
import {
  type JournalDatabase,
  type LocalEntry,
  openDatabase,
} from "./database";
import { type Connection, FakeServer } from "./fakeServer";
import { cryptoItems } from "./memoryStorage";
import { startReplication } from "./replication";

export const base64 = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes as Uint8Array).toString("base64");

export async function newKey(password: string) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, saltBytes);
  return { key, saltBytes, salt: base64(saltBytes) };
}
export type Key = Awaited<ReturnType<typeof newKey>>;
export const makeCurrent = ({ key, saltBytes }: Key) =>
  keyring.saveKey(key, saltBytes);

export let ids = 0;
export const newId = () => (++ids).toString(16).padStart(24, "0");

export let key: Key;
export let server: FakeServer;
export let userId: string;
export const running: { shutDown(): Promise<void> }[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  cryptoItems.clear();
  keyring.forgetKeys();
  key = await newKey("password");
  await makeCurrent(key);
  server = new FakeServer(key.salt);
  userId = newId();
});

afterEach(async () => {
  try {
    await Promise.all(running.splice(0).map((tab) => tab.shutDown()));
  } finally {
    vi.restoreAllMocks();
  }
});

/** Changes the password on another device. This one still has the old key. */
export async function changePasswordElsewhere(next: Key) {
  await server.changePassword(key.key, next.key, next.salt);
  key = next;
}

/** An entry as another device sends it to the server. */
export async function writtenElsewhere(
  text: string,
  fields: Partial<SyncEntry> = {}
): Promise<SyncEntry> {
  const { ciphertext, iv } = await encrypt(text, key.key);
  const now = new Date().toISOString();
  return {
    id: newId(),
    contentId: crypto.randomUUID(),
    status: "ACTIVE",
    ciphertext: base64(ciphertext),
    iv: base64(iv),
    salt: key.salt,
    prompt: null,
    version: 1,
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
}

/** Puts entries on the server, and returns their ids. */
export async function onServer(...texts: string[]) {
  const written = await Promise.all(
    texts.map((text) => writtenElsewhere(text))
  );
  written.forEach((entry) => server.write(entry));
  return written.map(({ id }) => id);
}

export async function editElsewhere(id: string, text: string) {
  const { ciphertext, iv, contentId } = await writtenElsewhere(text);
  server.write({ ...server.entries.get(id)!, ciphertext, iv, contentId });
  server.signal();
}

export function trashElsewhere(id: string) {
  const trashedAt = new Date().toISOString();
  server.write({ ...server.entries.get(id)!, status: "TRASHED", trashedAt });
  server.signal();
}

export function deleteElsewhere(id: string) {
  server.write({
    ...server.entries.get(id)!,
    status: "DELETED",
    ciphertext: null,
    iv: null,
  });
  server.signal();
}

/** Opens the user's database, as a tab does, without syncing it yet. */
export async function openTab() {
  const db = await openDatabase(userId);
  const connection: Connection = {};
  const pullsAfter = new Map<number, number>();
  const on = { staleKey: vi.fn(), error: vi.fn() };
  let replication: ReturnType<typeof startReplication> | undefined;

  const tab = {
    db,
    connection,
    on,
    sync() {
      const api = server.connect(connection);
      replication = startReplication(
        db,
        {
          push: api.push,
          changes: api.changes,
          async pull(input, options) {
            const page = await api.pull(input, options);
            pullsAfter.set(input.after, (pullsAfter.get(input.after) ?? 0) + 1);
            return page;
          },
        },
        on,
        { retryTime: 10 }
      );
      return replication;
    },
    /** How often the page after a checkpoint has been pulled. */
    pullsAfter: (checkpoint: number) => pullsAfter.get(checkpoint) ?? 0,
    /** Stops syncing, or resolves at once if it wasn't. */
    stop: async () => replication?.stop(),
    async shutDown() {
      await replication?.stop();
      await db.close();
    },
    find: async (id: string) =>
      (await db.entries.findOne(id).exec())?.toMutableJSON(),
    async create(text: string, fields: Partial<LocalEntry> = {}) {
      const entry = await writtenElsewhere(text, { version: 0, ...fields });
      await db.entries.insert({ ...entry, dirty: true });
      return entry.id;
    },
    async change(id: string, fields: Partial<LocalEntry>) {
      const doc = await db.entries.findOne(id).exec();
      await doc!.incrementalPatch({
        ...fields,
        dirty: true,
        updatedAt: new Date().toISOString(),
      });
    },
    edit: async (id: string, text: string) =>
      tab.change(id, await keyring.encryptEntry(text)),
    trash: (id: string) =>
      tab.change(id, {
        status: "TRASHED",
        trashedAt: new Date().toISOString(),
      }),
    restore: (id: string) =>
      tab.change(id, { status: "ACTIVE", trashedAt: null }),
  };
  running.push(tab);
  return tab;
}

export async function openSyncedTab() {
  const tab = await openTab();
  const { firstPull } = tab.sync();
  await firstPull;
  return tab;
}

export const read = (entry?: {
  ciphertext: string | null;
  iv: string | null;
  salt: string;
}) =>
  entry?.ciphertext
    ? keyring.decryptEntry(entry as Parameters<typeof keyring.decryptEntry>[0])
    : undefined;
export const textOnServer = (id: string) => read(server.entries.get(id));

export const setAsideTexts = async (db: JournalDatabase) =>
  Promise.all(
    (await db.setAside.find().exec()).map((row) => read(row.toJSON().entry))
  );
export const dirtyIds = async (db: JournalDatabase) =>
  (await db.entries.find({ selector: { dirty: true } }).exec()).map(
    ({ id }) => id
  );
export const refusals = async (db: JournalDatabase) =>
  (await db.refused.find().exec()).map((row) => row.toMutableJSON());

export const until = (check: () => unknown) =>
  vi.waitFor(check, { interval: 5, timeout: 4000 });
export const untilClean = (db: JournalDatabase) =>
  until(async () => expect(await dirtyIds(db)).toEqual([]));

/** A promise to wait at, and the function that lets everyone through. */
export function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  let reach = () => {};
  const reached = new Promise<void>((resolve) => (reach = resolve));
  return {
    open,
    reached,
    wait() {
      reach();
      return opened;
    },
  };
}

export type StorageMethod = "query" | "findDocumentsById" | "bulkWrite";

/** Makes calls of a storage method fail for as long as `shouldFail` says so. */
export function failStorage(
  method: StorageMethod,
  shouldFail: (collection: string, ...args: any[]) => boolean
) {
  const original = RxStorageInstanceDexie.prototype[method] as Function;
  return vi
    .spyOn(RxStorageInstanceDexie.prototype, method)
    .mockImplementation(function (this: any, ...args: any[]) {
      return shouldFail(this.collectionName, ...args)
        ? Promise.reject(new DOMException("Lost", "UnknownError"))
        : original.apply(this, args);
    });
}

/** Like failStorage(), but only the first of the calls that match fails. */
export function failOnce(...[method, matches]: Parameters<typeof failStorage>) {
  let failed = false;
  failStorage(method, (...args) => {
    if (failed || !matches(...args)) return false;
    return (failed = true);
  });
  return { hasFailed: () => failed };
}
