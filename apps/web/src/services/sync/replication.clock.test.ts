// What becomes of edits when the device's clock is wrong. RxDB finds the
// changes to send by the time at which they were written, but its own clock
// never goes back within a page. So each of these tests loads several pages.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JournalDatabase, LocalEntry } from "./database";
import type { Connection, FakeServer } from "./fakeServer";
import type { Replication } from "./replication";
import type { Key } from "./testKeys";

vi.mock("../localForage", () => import("./memoryStorage"));

// Loading RxDB for the first test can take seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let ids = 0;
const newId = () => (++ids).toString(16).padStart(24, "0");
const until = (check: () => unknown) =>
  vi.waitFor(check, { interval: 5, timeout: 4000 });

let clockIsOffBy = 0;
let userId: string;
let key: Key | undefined;
let server: FakeServer | undefined;
let close: (() => Promise<void>) | undefined;

beforeEach(() => {
  const { now } = Date;
  clockIsOffBy = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now() + clockIsOffBy);
  userId = newId();
  key = undefined;
  server = undefined;
});

afterEach(async () => {
  await close?.();
  vi.restoreAllMocks();
});

/** Closes the page that is open, and loads the app and RxDB anew. */
async function loadPage() {
  await close?.();
  vi.resetModules();
  const [database, replication, keyring, keys, { FakeServer }] =
    await Promise.all([
      import("./database"),
      import("./replication"),
      import("../keyring"),
      import("./testKeys"),
      import("./fakeServer"),
    ]);
  key ??= await keys.newKey("password");
  await keys.makeCurrent(key);
  server ??= new FakeServer(key.salt);

  const db = await database.openDatabase(userId);
  let syncing: Replication | undefined;
  close = async () => {
    close = undefined;
    await syncing?.stop();
    await db.close();
  };

  async function save(id: string, text: string) {
    const now = new Date(Date.now()).toISOString();
    const changes = {
      ...(await keyring.encryptEntry(text)),
      updatedAt: now,
      dirty: true,
    };
    const doc = await db.entries.findOne(id).exec();
    if (doc) return void (await doc.incrementalPatch(changes));
    const newEntry: Omit<LocalEntry, keyof typeof changes> = {
      id,
      status: "ACTIVE",
      prompt: null,
      version: 0,
      trashedAt: null,
      createdAt: now,
    };
    await db.entries.insert({ ...newEntry, ...changes });
  }

  return {
    db,
    save,
    sync(connection: Connection = {}) {
      const on = { staleKey: vi.fn(), error: vi.fn() };
      const api = server!.connect(connection);
      syncing = replication.startReplication(db, api, on, { retryTime: 10 });
      return syncing;
    },
    async textOnServer(id: string) {
      const entry = server!.entries.get(id);
      if (!entry?.ciphertext) return undefined;
      const { ciphertext, iv, salt } = entry;
      return keyring.decryptEntry({ ciphertext, iv: iv!, salt });
    },
  };
}

const dirtyIds = async (db: JournalDatabase) =>
  (await db.entries.find({ selector: { dirty: true } }).exec()).map(
    ({ id }) => id
  );
const untilClean = (db: JournalDatabase) =>
  until(async () => expect(await dirtyIds(db)).toEqual([]));

/** Loads a page, on which an entry is written and sent. */
async function syncedEntry() {
  const page = await loadPage();
  const id = newId();
  await page.sync().firstPull;
  await page.save(id, "first");
  await untilClean(page.db);
  return id;
}

it.each([
  ["was ahead until then", { atFirst: HOUR, whileWriting: 0 }],
  ["is behind meanwhile", { atFirst: 0, whileWriting: -DAY }],
])(
  "sends what was written offline if the clock %s",
  async (_, { atFirst, whileWriting }) => {
    clockIsOffBy = atFirst;
    const edited = await syncedEntry();

    clockIsOffBy = whileWriting;
    const offline = await loadPage();
    const created = newId();
    offline.sync({ offline: true });
    await offline.save(edited, "second");
    await offline.save(created, "new");

    clockIsOffBy = 0;
    const page = await loadPage();
    page.sync();
    await untilClean(page.db);
    expect(await page.textOnServer(edited)).toBe("second");
    expect(await page.textOnServer(created)).toBe("new");
    expect(await page.db.setAside.find().exec()).toEqual([]);
    // Each once.
    const sent = server!.pushes.flat();
    expect(sent.sort()).toEqual([edited, edited, created].sort());
  }
);

// RxDB drops the changes that it was told of before a resync, because it then
// looks for changes by their time.
it("sends an edit made just before a resync, after the clock was ahead", async () => {
  clockIsOffBy = HOUR;
  const id = await syncedEntry();

  clockIsOffBy = 0;
  const page = await loadPage();
  const { firstPull, resync } = page.sync();
  await firstPull;
  await page.db.requestIdlePromise();
  const subscription = page.db.entries.$.subscribe(() => resync());
  await page.save(id, "second");
  subscription.unsubscribe();
  await untilClean(page.db);
  expect(await page.textOnServer(id)).toBe("second");
});

it("tries an entry again whose key was added, after the clock was ahead", async () => {
  clockIsOffBy = HOUR;
  const id = await syncedEntry();

  clockIsOffBy = 0;
  const offline = await loadPage();
  await offline.save(id, "second");
  const { contentId, status } = server!.entries.get(id)!;
  // As the tab that syncs notes it. The key is there by now.
  await offline.db.refused.insert({
    id,
    reason: "UNKNOWN_KEY",
    base: { contentId, status },
    server: null,
  });

  const page = await loadPage();
  page.sync();
  await untilClean(page.db);
  expect(await page.textOnServer(id)).toBe("second");
  expect(await page.db.refused.find().exec()).toEqual([]);
});

it("doesn't write a missed edit again while it's being sent", async () => {
  clockIsOffBy = HOUR;
  const id = await syncedEntry();

  clockIsOffBy = 0;
  const offline = await loadPage();
  await offline.save(id, "second");

  const page = await loadPage();
  let isOffline = true;
  let failed = 0;
  page.sync({
    get pushError() {
      if (!isOffline) return undefined;
      failed++;
      return new Error("offline");
    },
  });
  // From now on RxDB is pushing it, until the device is online.
  await until(() => expect(failed).toBeGreaterThan(0));
  const writes = vi.fn();
  const subscription = page.db.entries.$.subscribe(writes);
  // The time between these is also how long it waits before it looks again.
  await until(() => expect(failed).toBeGreaterThan(20));
  subscription.unsubscribe();
  expect(writes).not.toHaveBeenCalled();

  isOffline = false;
  await untilClean(page.db);
  expect(await page.textOnServer(id)).toBe("second");
});

it("doesn't write a missed edit again if a newer one is being sent by then", async () => {
  clockIsOffBy = HOUR;
  const id = await syncedEntry();

  clockIsOffBy = 0;
  const offline = await loadPage();
  await offline.save(id, "second");

  const page = await loadPage();
  const { RxStorageInstanceDexie } = await import("rxdb/plugins/storage-dexie");
  const { gate } = await import("./testKeys");
  const search = gate();
  const { findDocumentsById } = RxStorageInstanceDexie.prototype;
  let isFirst = true;
  vi.spyOn(
    RxStorageInstanceDexie.prototype,
    "findDocumentsById"
  ).mockImplementation(async function (this: any, ids, withDeleted) {
    // RxDB missed the edit, so the search is the first to ask what was pushed.
    const isMeta = this.collectionName.startsWith("rx-replication-meta");
    if (isFirst && isMeta && ids.some((noted) => noted.includes(id))) {
      isFirst = false;
      await search.wait();
    }
    return findDocumentsById.call(this, ids, withDeleted);
  });
  let isOffline = true;
  let failed = 0;
  page.sync({
    get pushError() {
      if (!isOffline) return undefined;
      failed++;
      return new Error("offline");
    },
  });
  await search.reached;
  expect(failed).toBe(0);
  await page.save(id, "third");
  await until(() => expect(failed).toBeGreaterThan(0));
  const writes = vi.fn();
  const subscription = page.db.entries.$.subscribe(writes);
  search.open();
  const before = failed;
  await until(() => expect(failed).toBeGreaterThan(before + 20));
  subscription.unsubscribe();
  expect(writes).not.toHaveBeenCalled();

  isOffline = false;
  await untilClean(page.db);
  expect(await page.textOnServer(id)).toBe("third");
});

it("tries a missed edit less and less often while it can't note that it was pushed", async () => {
  clockIsOffBy = HOUR;
  const id = await syncedEntry();

  clockIsOffBy = 0;
  const offline = await loadPage();
  await offline.save(id, "second");

  const page = await loadPage();
  const { RxStorageInstanceDexie } = await import("rxdb/plugins/storage-dexie");
  const { bulkWrite } = RxStorageInstanceDexie.prototype;
  let isFull = true;
  let failures = 0;
  vi.spyOn(RxStorageInstanceDexie.prototype, "bulkWrite").mockImplementation(
    function (this: any, rows, context) {
      if (!isFull || context !== "replication-up-write-meta") {
        return bulkWrite.call(this, rows, context);
      }
      failures++;
      return Promise.reject(new DOMException("Full", "QuotaExceededError"));
    }
  );
  server!.pushes = [];
  const writes = vi.fn();
  const subscription = page.db.entries.$.subscribe(writes);
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  page.sync();
  await until(() => expect(failures).toBe(6));
  subscription.unsubscribe();
  const waits = timeouts.mock.calls.map(([, time]) => time!);
  const longer = [20, 40, 80, 160];
  expect(waits.filter((time) => longer.includes(time))).toEqual(longer);
  expect(server!.pushes).toHaveLength(6);
  expect(writes.mock.calls.length).toBeLessThanOrEqual(6);

  isFull = false;
  await untilClean(page.db);
  expect(await page.textOnServer(id)).toBe("second");
  expect(await page.db.setAside.find().exec()).toEqual([]);
});

it("doesn't send an entry again and again that the server refuses", async () => {
  clockIsOffBy = HOUR;
  const id = await syncedEntry();

  clockIsOffBy = 0;
  const offline = await loadPage();
  await offline.save(id, "too long for the server");
  server!.maxCiphertextBytes = 1;
  server!.pushes = [];

  const page = await loadPage();
  let pulls = 0;
  const { resync } = page.sync({ beforePull: () => pulls++ });
  await until(async () =>
    expect(await page.db.refused.find().exec()).toHaveLength(1)
  );
  const writes = vi.fn();
  const subscription = page.db.entries.$.subscribe(writes);
  for (let count = 0; count < 5; count++) {
    const before = pulls;
    await until(() => {
      resync();
      expect(pulls).toBeGreaterThan(before);
    });
  }
  subscription.unsubscribe();
  expect(server!.pushes).toEqual([[id]]);
  expect(writes).not.toHaveBeenCalled();
  expect(await dirtyIds(page.db)).toEqual([id]);
});
