import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openDatabase, read } from "./database";
import { writtenElsewhere } from "./testSetup";

vi.mock("../localForage", () => import("./memoryStorage"));

let users = 0;
const newUserId = () => `user${++users}`;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

/**
 * Makes the browser fail to open databases, such as while its disk is full.
 * Returns the connections that it opens from then on.
 */
function failOpening(shouldFail: (name: string) => boolean) {
  const connections: IDBDatabase[] = [];
  const open = IDBFactory.prototype.open;
  vi.spyOn(IDBFactory.prototype, "open").mockImplementation(function (
    this: IDBFactory,
    name,
    version
  ) {
    if (shouldFail(name)) throw new DOMException("Lost", "UnknownError");
    const request = open.call(this, name, version);
    request.addEventListener("success", () => connections.push(request.result));
    return request;
  });
  return connections;
}

// RxDB has an IndexedDB database for each collection, and one for itself.
const internalPart = "_rxdb_internal";
const collections = ["entries", "setAside", "sent", "refused", "markers"];

test.each([internalPart, ...collections])(
  "opens after the browser failed once to open %s",
  async (part) => {
    const userId = newUserId();
    const entry = { ...(await writtenElsewhere("Kept")), dirty: true };
    const before = await openDatabase(userId);
    await before.entries.insert(entry);
    await before.close();

    let isFailing = true;
    failOpening((name) => isFailing && name.endsWith(`--${part}`));
    // Nothing may be left open each time, because RxDB limits how much is.
    for (let attempt = 0; attempt < 9; attempt++) {
      await expect(openDatabase(userId)).rejects.toThrow("Lost");
    }
    isFailing = false;

    const db = await openDatabase(userId);
    const [kept] = await read(db.entries.find());
    expect(kept.toMutableJSON()).toEqual(entry);
    await db.close();
  }
);

interface LostConnection {
  name: string;
  connections: IDBDatabase[];
}

const waysToLoseIt = {
  "the browser closed": async ({ name, connections }: LostConnection) => {
    for (const connection of connections) {
      if (connection.name !== name) continue;
      connection.close();
      connection.onclose?.(new Event("close"));
    }
  },
  "was closed so that its database could be deleted": ({
    name,
  }: LostConnection) =>
    new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    }),
};

// A connection that a failed opening left behind would be used again, dead.
describe.each(Object.entries(waysToLoseIt))(
  "after RxDB's own connection %s",
  (_way, loseConnection) => {
    test.each(collections)(
      "opens if the browser had failed once to open %s",
      async (part) => {
        const userId = newUserId();
        let isFailing = true;
        const connections = failOpening(
          (name) => isFailing && name.endsWith(`--${part}`)
        );
        await expect(openDatabase(userId)).rejects.toThrow("Lost");
        isFailing = false;

        const name = `rxdb-dexie-journal-${userId}--0--${internalPart}`;
        expect(connections.map((connection) => connection.name)).toContain(name);
        await loseConnection({ name, connections });

        const db = await openDatabase(userId);
        expect(await read(db.entries.find())).toEqual([]);
        await db.close();
      }
    );
  }
);
