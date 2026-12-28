import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getJournalCache,
  getUndecryptableJournals,
  journalIndex,
} from "../journal";
import * as keyring from "../keyring";
import {
  countPendingEdits,
  countUnsynced,
  pauseSyncing,
  startAccount,
  stopAccount,
} from "./account";
import * as database from "./database";
import { createObjectId } from "../../utils/objectId";
import { deleteEntryForever, saveEntry, trashEntry } from "./entries";
import { type Connection, FakeServer } from "./fakeServer";
import { cryptoItems } from "./memoryStorage";
import { setAside } from "./setAside";
import {
  changePasswordElsewhere,
  deleteElsewhere,
  editElsewhere,
  key,
  makeCurrent,
  newId,
  newKey,
  onServer,
  read,
  server,
  textOnServer,
  until,
  userId,
  writtenElsewhere,
} from "./testSetup";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  unlockAgain: vi.fn(),
  journalStore: { clear: vi.fn(async () => {}) },
  rpc: {} as { sync: unknown },
  listeners: new Set<(connected: boolean) => void>(),
}));
vi.mock("../localForage", async () => ({
  ...(await import("./memoryStorage")),
  journalStore: mocks.journalStore,
}));
vi.mock("src/services/localForage", async () => ({
  ...(await import("./memoryStorage")),
  journalStore: mocks.journalStore,
}));
vi.mock("src/services/crypto", () => ({ unlockAgain: mocks.unlockAgain }));
vi.mock("src/services/rpc", () => ({
  rpc: mocks.rpc,
  onConnectionChange(listener: (connected: boolean) => void) {
    mocks.listeners.add(listener);
    listener(true);
    return () => mocks.listeners.delete(listener);
  },
}));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock("src/pages/_app", () => ({ queryClient: { setQueryData: vi.fn() } }));
vi.mock("quill", () => ({
  default: class {
    setContents() {
      throw new Error("Not a Delta");
    }
  },
}));

let connection: Connection;
/** Which server, and so which account, the connection reaches. */
let reached: FakeServer;

const status = () =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter(({ type }) => type === "network/setNetworkStatus")
    .pop()?.payload;
const openModals = () =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter(({ type }) => type === "modal/setModal")
    .map(({ payload }) => payload.name);
const texts = () =>
  Object.values(getJournalCache().journalsById)
    .map(({ plaintext }) => plaintext)
    .sort();
const untilLoaded = () =>
  until(() => expect(getJournalCache().loaded).toBe(true));
const setConnected = (connected: boolean) => {
  connection.offline = !connected;
  mocks.listeners.forEach((listener) => listener(connected));
};
const write = (plaintext: string, id = createObjectId()) =>
  saveEntry({ id, plaintext, prompt: null, baseContentId: null }).then(
    () => id
  );

beforeEach(() => {
  vi.stubGlobal("document", { createElement: () => ({}) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.dispatch.mockClear();
  mocks.unlockAgain.mockReset().mockResolvedValue(undefined);
  mocks.journalStore.clear.mockClear();
  connection = {};
  reached = server;
  const call = (name: string) => (...args) =>
    reached.connect(connection)[name](...args);
  mocks.rpc.sync = {
    pull: call("pull"),
    push: call("push"),
    changes: call("changes"),
  };
});

afterEach(stopAccount);

describe("an open account", () => {
  it("lists what is on the server, and what changes there", async () => {
    const [id] = await onServer("one", "two");
    await startAccount(userId);
    await untilLoaded();
    await until(() => expect(texts()).toEqual(["one", "two"]));
    await until(() => expect(status()).toBe("succeeded"));

    await editElsewhere(id, "changed");
    await until(() => expect(texts()).toEqual(["changed", "two"]));
    deleteElsewhere(id);
    await until(() => expect(texts()).toEqual(["two"]));
  });

  it("clears the old cache once everything is on this device, and not before", async () => {
    connection.offline = true;
    await startAccount(userId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mocks.journalStore.clear).not.toHaveBeenCalled();
    expect(getJournalCache().loaded).toBe(false);
  });

  it("clears the old cache after the first pull", async () => {
    await startAccount(userId);
    await until(() =>
      expect(mocks.journalStore.clear).toHaveBeenCalledTimes(1)
    );
  });

  it("is loaded offline if it was once", async () => {
    await onServer("one");
    await startAccount(userId);
    await untilLoaded();
    await until(() => expect(mocks.journalStore.clear).toHaveBeenCalled());
    await stopAccount();
    expect(getJournalCache()).toMatchObject({ loaded: false, journalsById: {} });

    connection.offline = true;
    await startAccount(userId);
    await untilLoaded();
    expect(texts()).toEqual(["one"]);
  });

  it("isn't loaded any more once its database is removed", async () => {
    await startAccount(userId);
    await until(() => expect(mocks.journalStore.clear).toHaveBeenCalled());
    await stopAccount();
    await database.removeDatabase(userId);

    connection.offline = true;
    await startAccount(userId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(getJournalCache().loaded).toBe(false);
  });

  it("shows whether a change is on its way or only on this device", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));

    setConnected(false);
    await write("offline");
    await until(() => expect(status()).toBe("saved"));
    await until(() => expect(texts()).toEqual(["offline"]));
    expect(await countUnsynced()).toBe(1);

    setConnected(true);
    expect(status()).toBe("pending");
  });

  it("shows that an entry the server refuses isn't synced", async () => {
    server.maxCiphertextBytes = 10;
    await startAccount(userId);
    await write("longer than that");
    await until(() => expect(status()).toBe("failed"));
    expect(await countUnsynced()).toBe(1);
  });

  it("lists an entry as deleted before the server knows", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const id = await write("text");
    await until(async () => expect(await textOnServer(id)).toBe("text"));
    connection.offline = true;

    await trashEntry(id);
    await until(() =>
      expect(getJournalCache().journalsById[id].status).toBe("TRASHED")
    );
    await deleteEntryForever(id);
    await until(() => expect(getJournalCache().journalsById).toEqual({}));
    expect(await countUnsynced()).toBe(1);
  });
});

describe("closing an account", () => {
  it("ignores a change that arrives after stopAccount()", async () => {
    const [id] = await onServer("one");
    await startAccount(userId);
    await until(() => expect(texts()).toEqual(["one"]));

    const stopping = stopAccount();
    expect(texts()).toEqual([]);
    await editElsewhere(id, "late");
    await stopping;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(getJournalCache()).toMatchObject({ loaded: false, journalsById: {} });
    expect(status()).toBe("idle");
    expect(mocks.listeners.size).toBe(0);
  });

  it("closes one that is still opening", async () => {
    await onServer("one");
    const starting = startAccount(userId);
    await stopAccount();
    await starting;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(texts()).toEqual([]);
  });

  it("doesn't show one account's entries in another", async () => {
    await onServer("one");
    await startAccount(userId);
    await until(() => expect(texts()).toEqual(["one"]));
    connection.offline = true;
    await startAccount(createObjectId());
    expect(texts()).toEqual([]);
  });
});

// Signing in in another tab replaces the session that all tabs share.
describe("another account's session", () => {
  it("shows and stores each account's own entries only, and misses none", async () => {
    await onServer("mine");
    const other = await newKey("another password");
    const others = new FakeServer(other.salt);
    for (let i = 0; i < 5; i++) {
      others.write({ ...(await writtenElsewhere("theirs")), id: newId() });
    }
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));

    reached = others;
    mocks.listeners.forEach((listener) => listener(false));
    mocks.listeners.forEach((listener) => listener(true));
    await until(() => expect(mocks.unlockAgain).toHaveBeenCalled());
    expect(texts()).toEqual(["mine"]);

    // Its owner is back, after writing on another device.
    await stopAccount();
    reached = server;
    await onServer("mine, written meanwhile");
    await startAccount(userId);
    await until(() =>
      expect(texts()).toEqual(["mine", "mine, written meanwhile"])
    );
  });
});

describe("a tab that isn't the one that syncs", () => {
  it("keeps the entries readable while it looks for the key of a password change", async () => {
    const openDatabase = database.openDatabase;
    let db!: database.JournalDatabase;
    vi.spyOn(database, "openDatabase").mockImplementation(async (user) => {
      db = await openDatabase(user);
      // Another tab leads. Its writes are made directly below, because only
      // one tab at a time can have the database open in a test.
      db.isLeader = () => false;
      db.waitForLeadership = () => new Promise(() => {});
      return db;
    });
    /** Stores an entry that the leading tab has pulled. */
    const store = (id: string) => {
      const { syncSeq, ...entry } = server.entries.get(id)!;
      const pulled = { ...entry, salt: server.salt!, dirty: false };
      return db.entries.incrementalUpsert(pulled);
    };

    const [id] = await onServer("one");
    await startAccount(userId);
    await store(id);
    await db.markers.insert({ id: "loaded" });
    await untilLoaded();
    expect(texts()).toEqual(["one"]);

    const oldKey = key;
    const next = await newKey("new password");
    await changePasswordElsewhere(next);
    const [added] = await onServer("written with the new key");
    await store(id);
    await store(added);
    await until(() => expect(mocks.unlockAgain).toHaveBeenCalled());
    // This change comes last, so the cache has dealt with those by then.
    await makeCurrent(oldKey);
    await write("later");
    await until(() => expect(texts()).toContain("later"));
    expect(texts()).toEqual(["later", "one"]);
    expect(getUndecryptableJournals()).toEqual([]);
    expect(journalIndex.search("one")).toEqual([id]);

    await makeCurrent(next);
    await startAccount(userId);
    await until(() =>
      expect(texts()).toEqual(["later", "one", "written with the new key"])
    );
    expect(getUndecryptableJournals()).toEqual([]);
    expect(openModals()).toEqual([]);
  });
});

describe("the key", () => {
  it("is looked for when it's stale, and syncing goes on once it's there", async () => {
    await onServer("one");
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await changePasswordElsewhere(await newKey("new password"));

    await until(() => expect(mocks.unlockAgain).toHaveBeenCalled());
    await makeCurrent(key);
    await startAccount(userId);

    const id = await write("with the new key");
    await until(async () =>
      expect(await textOnServer(id)).toBe("with the new key")
    );
    await until(() => expect(texts()).toEqual(["one", "with the new key"]));
  });

  it("stays quiet about a changed key while syncing is paused", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await pauseSyncing();
    await changePasswordElsewhere(await newKey("new password"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.unlockAgain).not.toHaveBeenCalled();
  });
});

describe("what only this device has", () => {
  let db!: database.JournalDatabase;
  beforeEach(() => {
    const { openDatabase } = database;
    vi.spyOn(database, "openDatabase").mockImplementation(async (user) => {
      const opened = await openDatabase(user);
      if (user === userId) db = opened;
      return opened;
    });
  });
  const counts = async () => [
    await countPendingEdits(),
    await countUnsynced(),
  ];
  /** Makes the server refuse the text of an entry that is about to be sent. */
  const refuse = async (reason: database.RefusalReason) => {
    await pauseSyncing();
    const id = await write("refused");
    await db.refused.insert({ id, reason, base: null, server: null });
    return id;
  };

  it("counts versions that were set aside, which aren't synced", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const entry = { ...(await writtenElsewhere("mine")), dirty: true };
    await setAside(db, entry, "edited");
    expect(await counts()).toEqual([{ waiting: 0, refused: [] }, 1]);
  });

  it("tells edits that will be synced from those that the server refuses", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const id = await refuse("TOO_LARGE");
    await write("waiting");
    const refused = [{ id, reason: "TOO_LARGE" }];
    expect(await counts()).toEqual([{ waiting: 1, refused }, 2]);
  });

  // Nothing of it is encrypted, and the user can't do more than delete it.
  it("leaves out an entry whose deletion is refused", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const id = await refuse("NOT_FOUND");
    await trashEntry(id);
    await deleteEntryForever(id);
    expect(await counts()).toEqual([{ waiting: 0, refused: [] }, 1]);
  });

  // It needs an earlier password, and a new one changes nothing about that.
  it("doesn't take an edit with an unknown key for one that is waiting", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await refuse("UNKNOWN_KEY");
    expect(await counts()).toEqual([{ waiting: 0, refused: [] }, 1]);
  });

  it("is encrypted with the new key after a password change, and the old one dropped", async () => {
    const [id] = await onServer("one");
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const mine = { ...(await writtenElsewhere("set aside")), dirty: true };
    await setAside(db, mine, "edited");
    await pauseSyncing();
    const added = await write("not synced yet");
    const oldSalt = key.salt;

    await changePasswordElsewhere(await newKey("new password"));
    await startAccount(userId);
    await until(() => expect(mocks.unlockAgain).toHaveBeenCalled());
    expect(cryptoItems.has(`keyring:${oldSalt}`)).toBe(true);
    await makeCurrent(key);
    await startAccount(userId);

    await until(() =>
      expect(cryptoItems.has(`keyring:${oldSalt}`)).toBe(false)
    );
    keyring.forgetKeys();
    await keyring.adoptKeyFor(key.salt);
    const row = await db.setAside.findOne().exec();
    expect(await read(row!.toJSON().entry)).toBe("set aside");
    for (const [entryId, text] of [
      [id, "one"],
      [added, "not synced yet"],
    ]) {
      const doc = await db.entries.findOne(entryId).exec();
      expect(await read(doc!.toJSON())).toBe(text);
    }
  });
});
