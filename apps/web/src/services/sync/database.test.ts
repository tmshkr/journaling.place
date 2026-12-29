import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openDatabase, read } from "./database";
import { writtenElsewhere } from "./testSetup";

vi.mock("../localForage", () => import("./memoryStorage"));

let users = 0;
const newUserId = () => `user${++users}`;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

/** Makes the browser fail to open databases, such as while its disk is full. */
function failOpening(shouldFail: (name: string) => boolean) {
  const open = IDBFactory.prototype.open;
  vi.spyOn(IDBFactory.prototype, "open").mockImplementation(function (
    this: IDBFactory,
    name,
    version
  ) {
    if (shouldFail(name)) throw new DOMException("Lost", "UnknownError");
    return open.call(this, name, version);
  });
}

// RxDB has an IndexedDB database for each collection, and one for itself.
const parts = [
  "_rxdb_internal",
  "entries",
  "setAside",
  "sent",
  "refused",
  "markers",
];
test.each(parts)(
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
