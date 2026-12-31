import "fake-indexeddb/auto";
import type { SyncEntry } from "common/sync/schemas.ts";
import { ORPCError } from "@orpc/client";
import { RxStorageInstanceDexie } from "rxdb/plugins/storage-dexie";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import {
  getJournalCache,
  getUndecryptableJournals,
  journalIndex,
} from "../journal";
import { deriveKey, encrypt } from "../cipher";
import { canDecrypt, createKeyCheck } from "../keyCheck";
import * as keyring from "../keyring";
import {
  countPendingEdits,
  countUnsynced,
  findSamples,
  pauseSyncing,
  setAsideLockedEdits,
  openWithoutSyncing,
  startAccount,
  stopAccount,
  unlockEdits,
  unlockVersions,
  discardVersion,
  loadVersion,
  saveAsNewEntry,
  useThisVersion as putInPlace,
} from "./account";
import * as database from "./database";
import * as missingKeyCheck from "./missingKeyCheck";
import { createObjectId } from "../../utils/objectId";
import { closeModal } from "../../store/modal";
import type { ReviewChoice } from "./review";
import { deleteEntryForever, saveEntry, trashEntry } from "./entries";
import { type Connection, FakeServer } from "./fakeServer";
import { cryptoItems } from "./memoryStorage";
import { setAside } from "./setAside";
import {
  base64,
  changePasswordElsewhere,
  deleteElsewhere,
  editElsewhere,
  gate,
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

// Some look through the databases of every test before them, which can take
// seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  unlockAgain: vi.fn(),
  journalStore: { clear: vi.fn(async () => {}) },
  rpc: {} as { sync: unknown },
  listeners: new Set<(connected: boolean) => void>(),
  user: null as { id: string } | null,
  session: null as { id: string } | null,
  refreshSession: vi.fn(async () => true),
  resetRpc: vi.fn(async () => {}),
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
vi.mock("src/services/authClient", () => ({
  getAccountUser: () => mocks.user,
  getSessionUser: () => mocks.session,
  refreshSession: mocks.refreshSession,
}));
vi.mock("src/services/rpc", () => ({
  rpc: mocks.rpc,
  resetRpc: mocks.resetRpc,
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
  mocks.user = { id: userId };
  mocks.session = mocks.user;
  mocks.refreshSession.mockReset().mockResolvedValue(true);
  mocks.resetRpc.mockClear();
  connection = {};
  reached = server;
  const call =
    (name: string) =>
    (...args) =>
      reached.connect(connection)[name](...args);
  mocks.rpc.sync = {
    pull: call("pull"),
    push: call("push"),
    changes: call("changes"),
    getKeyCheck: call("getKeyCheck"),
    addKeyCheck: call("addKeyCheck"),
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

  // As a password change does, which waits until everything is synced.
  it("syncs now if it's started while it is syncing", async () => {
    await startAccount(userId);
    await untilLoaded();
    await until(() => expect(status()).toBe("succeeded"));
    const pulled = vi.fn();
    connection.beforePull = pulled;
    await startAccount(userId);
    await until(() => expect(pulled).toHaveBeenCalled());
  });

  it("goes on showing after a reconnect that the storage fails", async () => {
    await startAccount(userId);
    await untilLoaded();
    const { bulkWrite } = RxStorageInstanceDexie.prototype;
    vi.spyOn(RxStorageInstanceDexie.prototype, "bulkWrite").mockImplementation(
      function (this: any, rows, context) {
        return context === "replication-up-write-meta"
          ? Promise.reject(new DOMException("Full", "QuotaExceededError"))
          : bulkWrite.call(this, rows, context);
      }
    );
    await write("no room to note it");
    await until(() => expect(status()).toBe("failed"));
    setConnected(false);
    setConnected(true);
    expect(status()).toBe("failed");
    vi.mocked(RxStorageInstanceDexie.prototype.bulkWrite).mockRestore();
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
    expect(getJournalCache()).toMatchObject({
      loaded: false,
      journalsById: {},
    });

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
    expect(await countUnsynced()).toMatchObject({ edits: 1, setAside: 0 });

    setConnected(true);
    expect(status()).toBe("pending");
  });

  it("shows that an entry the server refuses isn't synced", async () => {
    server.maxCiphertextBytes = 10;
    await startAccount(userId);
    await write("longer than that");
    await until(() => expect(status()).toBe("failed"));
    expect(await countUnsynced()).toMatchObject({ edits: 1, setAside: 0 });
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
    expect(await countUnsynced()).toMatchObject({ edits: 1, setAside: 0 });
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

    expect(getJournalCache()).toMatchObject({
      loaded: false,
      journalsById: {},
    });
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
describe("an account that is open without syncing", () => {
  it("stores what is written, and sends it once it syncs again", async () => {
    await startAccount(userId);
    await untilLoaded();
    await openWithoutSyncing(userId);
    const id = await write("written meanwhile");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(texts()).toContain("written meanwhile");
    expect(server.entries.has(id)).toBe(false);

    await startAccount(userId);
    await until(() => expect(server.entries.has(id)).toBe(true));
  });

  it("lets a write go on that has waited for the account", async () => {
    const written = write("typed too early");
    await openWithoutSyncing(userId);
    const id = await written;
    expect(server.entries.has(id)).toBe(false);
  });
});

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

describe("the key check of an account from before there were any", () => {
  let attempts: MockInstance<typeof missingKeyCheck.addMissingKeyCheck>;
  beforeEach(() => {
    attempts = vi.spyOn(missingKeyCheck, "addMissingKeyCheck");
  });
  const untilAdded = () => until(() => expect(server.keyCheck).not.toBeNull());
  /** Waits until the account has tried to add one, and that has ended. */
  async function untilTried() {
    await until(() => expect(attempts).toHaveBeenCalledOnce());
    await Promise.allSettled([attempts.mock.results[0].value]);
  }

  /** An entry with the account's salt, but another password's key. */
  async function withOtherKey(): Promise<Partial<SyncEntry>> {
    const other = await deriveKey("another password", key.saltBytes);
    const { ciphertext, iv } = await encrypt("theirs", other);
    return { ciphertext: base64(ciphertext), iv: base64(iv) };
  }

  it("is added once this device has read every entry", async () => {
    await onServer("one", "two");
    await startAccount(userId);
    await untilAdded();
    expect(await canDecrypt(key.key, server.keyCheck!)).toBe(true);
  });

  it("is added for an account without entries too", async () => {
    await startAccount(userId);
    await untilAdded();
  });

  it("isn't added before all the entries are here", async () => {
    await onServer("one");
    const opened = gate();
    connection.beforePull = () => opened.wait();
    await startAccount(userId);
    await opened.reached;
    expect(attempts).not.toHaveBeenCalled();
    opened.open();
    await untilAdded();
  });

  it("isn't added if an entry has another key", async () => {
    await onServer("one");
    server.write(await writtenElsewhere("theirs", await withOtherKey()));
    await startAccount(userId);
    await untilTried();
    expect(server.keyCheck).toBeNull();
  });

  it("isn't added if a version that was set aside has another key", async () => {
    const version = await writtenElsewhere("theirs", await withOtherKey());
    const db = await database.openDatabase(userId);
    await setAside(db, { ...version, dirty: true }, "edited");
    await db.close();
    await startAccount(userId);
    await untilTried();
    expect(server.keyCheck).toBeNull();
  });

  // The server may have another text for it, which isn't here.
  it("waits until every edit is synced", async () => {
    const [pulling, pushing] = [gate(), gate()];
    connection.beforePull = () => pulling.wait();
    connection.beforePushReply = () => pushing.wait();
    await startAccount(userId);
    await write("not synced yet");
    pulling.open();
    await untilLoaded();
    await pushing.reached;
    await untilTried();
    expect(server.keyCheck).toBeNull();
    pushing.open();
    await untilAdded();
  });

  it("waits for an edit that is made just before it looks for some", async () => {
    const [asking, pushing] = [gate(), gate()];
    const { getKeyCheck } = mocks.rpc.sync as any;
    (mocks.rpc.sync as any).getKeyCheck = async (...args) => {
      await asking.wait();
      return getKeyCheck(...args);
    };
    connection.beforePushReply = () => pushing.wait();
    await startAccount(userId);
    await asking.reached;
    // The account has seen by now that nothing was waiting to be synced.
    await until(() => expect(status()).toBe("succeeded"));
    await write("not synced yet");
    await pushing.reached;
    asking.open();
    await untilTried();
    expect(server.keyCheck).toBeNull();
    pushing.open();
    await untilAdded();
  });

  it("is tried again when the connection is back", async () => {
    const { addKeyCheck } = mocks.rpc.sync as any;
    (mocks.rpc.sync as any).addKeyCheck = async () => {
      throw new Error("connection lost");
    };
    await startAccount(userId);
    await untilTried();
    expect(server.keyCheck).toBeNull();
    (mocks.rpc.sync as any).addKeyCheck = addKeyCheck;
    setConnected(false);
    setConnected(true);
    await untilAdded();
  });

  it("doesn't ask on and on about an edit that this tab never hears of", async () => {
    attempts.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return true;
    });
    await startAccount(userId);
    await untilTried();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(attempts).toHaveBeenCalledOnce();

    setConnected(false);
    setConnected(true);
    expect(attempts).toHaveBeenCalledTimes(2);
  });

  it("stays the one that is there", async () => {
    const other = await deriveKey("another password", key.saltBytes);
    const first = await createKeyCheck(other);
    server.keyCheck = first;
    await startAccount(userId);
    await untilTried();
    expect(server.keyCheck).toEqual(first);
  });

  it("is never made for another account that the connection has by now", async () => {
    const others = new FakeServer((await newKey("another password")).salt);
    const { getKeyCheck } = mocks.rpc.sync as any;
    (mocks.rpc.sync as any).getKeyCheck = async (...args) => {
      const answer = await getKeyCheck(...args);
      reached = others;
      return answer;
    };
    await startAccount(userId);
    await untilTried();
    expect(reached).toBe(others);
    expect(others.keyCheck).toBeNull();
    expect(server.keyCheck).toBeNull();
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
  const counts = async () => {
    const { edits, setAside } = await countUnsynced();
    return [await countPendingEdits(), edits, setAside];
  };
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
    expect(await counts()).toEqual([{ waiting: 0, refused: [] }, 0, 1]);
  });

  it("tells edits that will be synced from those that the server refuses", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const id = await refuse("TOO_LARGE");
    await write("waiting");
    const refused = [{ id, reason: "TOO_LARGE" }];
    expect(await counts()).toEqual([{ waiting: 1, refused }, 2, 0]);
  });

  // Nothing of it is encrypted, and the user can't do more than delete it.
  it("leaves out an entry whose deletion is refused", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const id = await refuse("NOT_FOUND");
    await trashEntry(id);
    await deleteEntryForever(id);
    expect(await counts()).toEqual([{ waiting: 0, refused: [] }, 1, 0]);
  });

  // It needs an earlier password, and a new one changes nothing about that.
  it("doesn't take an edit with an unknown key for one that is waiting", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await refuse("UNKNOWN_KEY");
    expect(await counts()).toEqual([{ waiting: 0, refused: [] }, 1, 0]);
  });

  it("counts an entry once, whether its edit is stored, only typed or both", async () => {
    await startAccount(userId);
    await pauseSyncing();
    const id = await write("stored");
    expect(await countUnsynced([id, newId()])).toMatchObject({
      edits: 2,
      setAside: 0,
    });
  });

  it("says why some of it is never synced", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await refuse("TOO_LARGE");
    await refuse("BAD_REQUEST");
    // It syncs once the user enters the password.
    await refuse("UNKNOWN_KEY");
    await write("waiting");
    for (const reason of ["edited", "deleted", "deleted", "locked"] as const) {
      const entry = { ...(await writtenElsewhere(reason)), dirty: true };
      await setAside(db, entry, reason);
    }
    expect(await countUnsynced()).toEqual({
      edits: 4,
      refused: 2,
      setAside: 4,
      setAsideBecause: { edited: 1, deleted: 2, locked: 1 },
    });
  });

  it("has what a password can be checked with, also while it isn't open", async () => {
    expect(await findSamples(key.salt)).toEqual([]);
    expect(await database.listAccounts()).not.toContain(userId);
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await pauseSyncing();
    await write("in place");
    const entry = { ...(await writtenElsewhere("aside")), dirty: true };
    await setAside(db, entry, "edited");
    const earlier = { ...(await writtenElsewhere("earlier")), dirty: true };
    await setAside(db, { ...earlier, salt: "an earlier one" }, "locked");
    await stopAccount();

    const samples = await findSamples(key.salt);
    const texts = samples.map((sample) => read({ ...sample, salt: key.salt }));
    expect((await Promise.all(texts)).sort()).toEqual(["aside", "in place"]);
  });

  it("is counted while the account isn't open", async () => {
    expect(await countUnsynced()).toMatchObject({ edits: 0, setAside: 0 });
    // Nothing was stored just by counting.
    expect(await database.listAccounts()).not.toContain(userId);
    await startAccount(userId);
    await pauseSyncing();
    await write("text");
    await stopAccount();
    expect(await countUnsynced()).toMatchObject({ edits: 1, setAside: 0 });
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

describe("when the server refuses the connection's session", () => {
  const refuse = () => {
    connection.pushError = new ORPCError("UNAUTHORIZED");
  };

  it("finds out that it has expired, and goes on saving", async () => {
    await startAccount(userId);
    await untilLoaded();
    mocks.refreshSession.mockImplementation(async () => {
      mocks.session = null;
      return true;
    });
    refuse();
    const id = await write("text");
    await until(() => expect(mocks.refreshSession).toHaveBeenCalled());
    expect(mocks.resetRpc).not.toHaveBeenCalled();
    await write("more");
    await until(() => expect(texts()).toEqual(["more", "text"]));
    expect(await countUnsynced()).toMatchObject({ edits: 2, setAside: 0 });
    expect(server.entries.has(id)).toBe(false);
  });

  it("reconnects if the user has signed in again", async () => {
    await startAccount(userId);
    await untilLoaded();
    mocks.resetRpc.mockImplementationOnce(async () => {
      connection.pushError = undefined;
    });
    refuse();
    await write("text");
    await until(() => expect(mocks.resetRpc).toHaveBeenCalled());
  });

  it("doesn't use another account's session", async () => {
    await startAccount(userId);
    await untilLoaded();
    mocks.refreshSession.mockImplementation(async () => {
      mocks.session = { id: "another" };
      return true;
    });
    refuse();
    await write("text");
    await until(() => expect(mocks.refreshSession).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.resetRpc).not.toHaveBeenCalled();
  });
});

describe("versions that were set aside", () => {
  const listed = () =>
    mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter(({ type }) => type === "setAside/setVersions")
      .pop()?.payload;
  let db!: database.JournalDatabase;

  beforeEach(async () => {
    const { openDatabase } = database;
    vi.spyOn(database, "openDatabase").mockImplementation(
      async (user) => (db = await openDatabase(user))
    );
    await startAccount(userId);
    await untilLoaded();
  });

  it("are listed without their text, until the account is closed", async () => {
    const [second, first] = [newId(), newId()].reverse();
    const version = async (id: string) => ({
      ...(await writtenElsewhere("secret", { id })),
      dirty: true,
    });
    await setAside(db, await version(first), "edited");
    await setAside(db, await version(second), "deleted");
    await setAside(db, await version(first), "locked");
    const ofEntry = (entryId: string, reason: string) => ({
      id: expect.stringContaining(`${entryId}:`),
      entryId,
      reason,
      createdAt: expect.any(String),
    });
    await until(() =>
      expect(listed()).toEqual([
        ofEntry(first, "edited"),
        ofEntry(first, "locked"),
        ofEntry(second, "deleted"),
      ])
    );

    const [row] = await db.setAside.find().exec();
    await row.remove();
    await until(() => expect(listed()).toHaveLength(2));

    await stopAccount();
    expect(listed()).toEqual([]);
  });

  it("can be read with an earlier password, if it's that of one of them", async () => {
    const earlier = await newKey("earlier password");
    const id = newId();
    await makeCurrent(earlier);
    const text = await keyring.encryptEntry("written before");
    await makeCurrent(key);
    keyring.forgetKeys();
    cryptoItems.delete(`keyring:${earlier.salt}`);
    await makeCurrent(key);
    const entry = { ...(await writtenElsewhere("", { id })), ...text };
    await setAside(db, { ...entry, dirty: true }, "locked");

    // The current one is right for nothing here.
    expect(await unlockVersions("password")).toBe(false);
    expect(await unlockVersions("something else")).toBe(false);
    expect(keyring.hasKeyFor(earlier.salt)).toBe(false);
    expect(await unlockVersions("earlier password")).toBe(true);
    expect(await keyring.decryptEntry(text)).toBe("written before");
  });

  it("aren't shown any more once another account is opened", async () => {
    await stopAccount();
    expect(mocks.dispatch).toHaveBeenCalledWith(closeModal("ReviewVersions"));
  });
});

// They were kept at a logout, which removed the keys, and the password was
// changed on another device before the user signed in here again.
describe("edits that need an earlier password", () => {
  let db!: database.JournalDatabase;
  /** Ids of an entry that the server has too, and of one that it doesn't. */
  let edited: string;
  let added: string;
  let lockedVersions: string[];

  const lockedEdits = () =>
    mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter(({ type }) => type === "modal/setLockedEdits")
      .pop()?.payload.count ?? 0;
  const untilAskedFor = (count: number) =>
    until(() => expect(lockedEdits()).toBe(count));
  const neverSynced = () =>
    mocks.dispatch.mock.calls
      .map(([action]) => action)
      .filter(({ type }) => type === "modal/setLockedEdits")
      .pop()?.payload.neverSynced;
  const dirty = async () => (await countUnsynced()).edits;
  const versionOf = ({ id, contentId }: database.LocalEntry) =>
    `${id}:${contentId}`;
  const setAsideTexts = async () =>
    Promise.all(
      (await db.setAside.find().exec()).map((row) => read(row.toJSON().entry))
    );

  async function loseKeysAndChangePassword(password: string) {
    await stopAccount();
    keyring.forgetKeys();
    cryptoItems.clear();
    await changePasswordElsewhere(await newKey(password));
    await makeCurrent(key);
  }

  beforeEach(async () => {
    const { openDatabase } = database;
    vi.spyOn(database, "openDatabase").mockImplementation(async (user) => {
      const opened = await openDatabase(user);
      if (user === userId) db = opened;
      return opened;
    });
    [edited] = await onServer("original");
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await pauseSyncing();
    const { contentId } = server.entries.get(edited)!;
    await saveEntry({
      id: edited,
      plaintext: "locked edit",
      prompt: null,
      baseContentId: contentId,
    });
    added = await write("locked entry");
    const docs = await db.entries.find().exec();
    lockedVersions = docs.map((doc) => versionOf(doc.toMutableJSON()));
  });

  it("are asked for, and don't keep the rest from syncing", async () => {
    await loseKeysAndChangePassword("new password");
    const [other] = await onServer("from elsewhere");
    await startAccount(userId);
    await untilAskedFor(2);
    // The other one is on the server, whose version takes its place if skipped.
    expect(neverSynced()).toBe(1);
    const id = await write("with the new key");
    await until(async () =>
      expect(await textOnServer(id)).toBe("with the new key")
    );
    await until(() => expect(texts()).toContain("from elsewhere"));
    expect(getJournalCache().journalsById[other]).toBeDefined();
    await until(async () => expect(await dirty()).toBe(2));
  });

  it("aren't asked for while a kept key fits", async () => {
    await stopAccount();
    await changePasswordElsewhere(await newKey("new password"));
    await makeCurrent(key);
    await startAccount(userId);
    await until(async () => expect(await dirty()).toBe(0));
    expect(await textOnServer(edited)).toBe("locked edit");
    expect(lockedEdits()).toBe(0);
  });

  it("aren't asked for if only the status changed, which syncs without the key", async () => {
    await startAccount(userId);
    await until(async () => expect(await dirty()).toBe(0));
    await pauseSyncing();
    await trashEntry(edited);
    await loseKeysAndChangePassword("new password");
    await startAccount(userId);
    await until(() =>
      expect(server.entries.get(edited)!.status).toBe("TRASHED")
    );
    await until(async () => expect(await dirty()).toBe(0));
    expect(lockedEdits()).toBe(0);
  });

  it("sync once the password is right, and a wrong one can be tried again", async () => {
    await loseKeysAndChangePassword("new password");
    await startAccount(userId);
    await untilAskedFor(2);

    expect(await unlockEdits("new password")).toBe(false);
    expect(await dirty()).toBe(2);
    expect(lockedEdits()).toBe(2);

    expect(await unlockEdits("password")).toBe(true);
    await untilAskedFor(0);
    await until(async () => expect(await dirty()).toBe(0));
    expect(await textOnServer(edited)).toBe("locked edit");
    expect(await textOnServer(added)).toBe("locked entry");
    await until(() => expect(texts()).toEqual(["locked edit", "locked entry"]));
    expect(await setAsideTexts()).toEqual([]);
  });

  it("can need several earlier passwords", async () => {
    await loseKeysAndChangePassword("second password");
    await startAccount(userId);
    await untilAskedFor(2);
    await pauseSyncing();
    const later = await write("locked later");
    await loseKeysAndChangePassword("new password");
    await startAccount(userId);
    await untilAskedFor(3);

    expect(await unlockEdits("second password")).toBe(true);
    await untilAskedFor(2);
    await until(async () =>
      expect(await textOnServer(later)).toBe("locked later")
    );
    expect(await unlockEdits("password")).toBe(true);
    await untilAskedFor(0);
    await until(async () => expect(await dirty()).toBe(0));
  });

  it("are set aside, readable, if the entry changed elsewhere too", async () => {
    await loseKeysAndChangePassword("new password");
    await editElsewhere(edited, "theirs");
    await startAccount(userId);
    await untilAskedFor(2);
    await unlockEdits("password");
    await until(async () => expect(await dirty()).toBe(0));
    expect(await textOnServer(edited)).toBe("theirs");
    expect(await setAsideTexts()).toEqual(["locked edit"]);
  });

  it("stay in place if the entry changes elsewhere while the app asks", async () => {
    await loseKeysAndChangePassword("new password");
    await startAccount(userId);
    await untilAskedFor(2);
    await editElsewhere(edited, "theirs");
    const [other] = await onServer("pulled after that");
    server.signal();
    await until(() =>
      expect(getJournalCache().journalsById[other]).toBeDefined()
    );
    expect(await dirty()).toBe(2);
    expect(lockedEdits()).toBe(2);

    await unlockEdits("password");
    await until(async () => expect(await dirty()).toBe(0));
    expect(await textOnServer(edited)).toBe("theirs");
    expect(await setAsideTexts()).toEqual(["locked edit"]);
  });

  describe("when the user skips that", () => {
    /**
     * Notes any moment at which a locked edit isn't stored anywhere. Writes to
     * a collection for which `shouldFail` returns true fail.
     *
     * It follows the writes and never reads, because RxDB can't close the
     * database during a write, and a read may never end while that closes.
     */
    function watchForLoss(shouldFail = (collection: string) => false) {
      const missing: string[] = [];
      const inPlace = new Map(
        lockedVersions.map((version) => [version.split(":")[0], version])
      );
      const aside = new Set<string>();
      const { bulkWrite } = RxStorageInstanceDexie.prototype;
      vi.spyOn(
        RxStorageInstanceDexie.prototype,
        "bulkWrite"
      ).mockImplementation(async function (this: any, rows, context) {
        if (shouldFail(this.collectionName)) {
          throw new DOMException("Full", "QuotaExceededError");
        }
        const result = await bulkWrite.call(this, rows, context);
        const failed = new Set(result.error.map((error) => error.documentId));
        for (const { document } of rows as { document: any }[]) {
          if (failed.has(document.id)) continue;
          if (this.collectionName === "setAside") aside.add(document.id);
          if (this.collectionName === "entries") {
            inPlace.set(document.id, versionOf(document));
          }
        }
        missing.push(
          ...lockedVersions.filter(
            (version) =>
              !aside.has(version) && ![...inPlace.values()].includes(version)
          )
        );
        return result;
      });
      return missing;
    }
    async function findMissing() {
      const inPlace = (await db.entries.find().exec()).map((doc) =>
        versionOf(doc.toMutableJSON())
      );
      const aside = (await db.setAside.find().exec()).map(({ id }) => id);
      return lockedVersions.filter(
        (version) => !inPlace.includes(version) && !aside.includes(version)
      );
    }

    async function expectSetAside() {
      await until(async () =>
        expect(await countUnsynced()).toMatchObject({ edits: 0, setAside: 2 })
      );
      await until(() => expect(texts()).toEqual(["original"]));
      expect(server.entries.has(added)).toBe(false);
      expect(await textOnServer(edited)).toBe("original");
      expect(await findMissing()).toEqual([]);
      // Still encrypted, for whoever remembers the password later.
      const [row] = await db.setAside.find().exec();
      expect(row.entry.ciphertext).toBeTruthy();
      await expect(read(row.toJSON().entry)).rejects.toThrow("No key");
    }

    beforeEach(async () => {
      await loseKeysAndChangePassword("new password");
      await startAccount(userId);
      await untilAskedFor(2);
    });

    it("are set aside, and the server's versions take their place", async () => {
      const missing = watchForLoss();
      const other = await write("not locked");
      await setAsideLockedEdits();
      expect(lockedEdits()).toBe(0);
      await until(async () =>
        expect(await textOnServer(other)).toBe("not locked")
      );
      await deleteElsewhere(other);
      await expectSetAside();
      expect(missing).toEqual([]);
    });

    it("aren't asked for again after a restart without a connection", async () => {
      connection.offline = true;
      await setAsideLockedEdits();
      expect(await countUnsynced()).toMatchObject({ edits: 0, setAside: 2 });
      await stopAccount();
      mocks.dispatch.mockClear();
      await startAccount(userId);
      await until(() => expect(getJournalCache().loaded).toBe(true));
      expect(lockedEdits()).toBe(0);
      expect(await findMissing()).toEqual([]);

      await stopAccount();
      connection.offline = false;
      await startAccount(userId);
      await expectSetAside();
    });

    // The server's versions haven't taken their place yet.
    it("sync after all if the password is entered while there is no connection", async () => {
      connection.offline = true;
      await setAsideLockedEdits();
      await stopAccount();
      await startAccount(userId);
      await until(() => expect(getJournalCache().loaded).toBe(true));
      expect(await unlockVersions("password")).toBe(true);
      connection.offline = false;
      server.signal();
      await until(async () =>
        expect(await textOnServer(edited)).toBe("locked edit")
      );
      await until(async () =>
        expect(await textOnServer(added)).toBe("locked entry")
      );
    });

    it("keeps a version of the server's that changed or was deleted meanwhile", async () => {
      await editElsewhere(edited, "theirs");
      await setAsideLockedEdits();
      await until(() => expect(texts()).toEqual(["theirs"]));
      expect(await countUnsynced()).toMatchObject({ edits: 0, setAside: 2 });
    });

    describe("and then reviewed", () => {
      const pause = () => new Promise((resolve) => setTimeout(resolve, 50));
      const listedIds = () =>
        mocks.dispatch.mock.calls
          .map(([action]) => action)
          .filter(({ type }) => type === "setAside/setVersions")
          .pop()
          ?.payload.map(({ id }) => id);
      const versionIdOf = (entryId: string) =>
        lockedVersions.find((version) => version.startsWith(entryId))!;
      const load = async (entryId: string) =>
        (await loadVersion(versionIdOf(entryId)))!;
      async function choose(
        carryOut: (choice: ReviewChoice) => Promise<unknown>,
        entryId: string
      ) {
        const { id, entry } = await load(entryId);
        return carryOut({ id, shown: entry });
      }
      const rows = async () =>
        (await db.setAside.find().exec()).map(({ id }) => id);
      async function reconnect() {
        connection.offline = false;
        // Or it waits before it tries again.
        await pauseSyncing();
        await startAccount(userId);
        await until(async () =>
          expect(
            await db.entries.find({ selector: { dirty: true } }).exec()
          ).toEqual([])
        );
      }

      describe("before the server's version is in place", () => {
        beforeEach(async () => {
          connection.offline = true;
          await setAsideLockedEdits();
          mocks.dispatch.mockClear();
        });

        /** The server's version wins, and nothing is asked or listed again. */
        async function expectDiscarded() {
          await reconnect();
          await until(() => expect(texts()).toContain("original"));
          expect(texts()).not.toContain("locked edit");
          expect(await textOnServer(edited)).toBe("original");
          expect(lockedEdits()).toBe(0);
          await until(async () =>
            expect(await rows()).not.toContain(versionIdOf(edited))
          );
        }

        it("one can be discarded without its password", async () => {
          expect(await load(edited)).toMatchObject({
            text: null,
            canUse: false,
            entry: { isPending: true },
          });
          await choose(discardVersion, edited);
          await until(() => expect(listedIds()).toEqual([versionIdOf(added)]));
          expect(await loadVersion(versionIdOf(edited))).toBeNull();
          // The user wouldn't lose it, and it isn't sent.
          expect(await countUnsynced()).toMatchObject({
            edits: 0,
            setAside: 1,
          });
          await expectDiscarded();
        });

        it("one that never synced is gone once it's discarded", async () => {
          await choose(discardVersion, added);
          await reconnect();
          await until(() => expect(texts()).toEqual(["original"]));
          expect(server.entries.has(added)).toBe(false);
          await until(async () =>
            expect(await rows()).toEqual([versionIdOf(edited)])
          );
        });

        it("one stays discarded after its password is entered for another", async () => {
          await choose(discardVersion, edited);
          expect(await unlockVersions("password")).toBe(true);
          await expectDiscarded();
          expect(await textOnServer(added)).toBe("locked entry");
        });

        it("one can be discarded once it has been read", async () => {
          expect(await unlockVersions("password")).toBe(true);
          expect(await load(edited)).toMatchObject({
            text: "locked edit",
            canUse: false,
            entry: { isPending: true },
          });
          await choose(discardVersion, edited);
          await expectDiscarded();
        });

        // Calls made without a connection wait for it.
        it("a discarded text isn't sent by a call that was waiting", async () => {
          let connect = () => {};
          const connected = new Promise<void>((resolve) => (connect = resolve));
          const sync = mocks.rpc.sync as any;
          const { push } = sync;
          const waiting = vi.fn();
          sync.push = async (input: any, options: { signal: AbortSignal }) => {
            if (input.rows.some(({ entry }) => entry.ciphertext)) waiting();
            await connected;
            options.signal.throwIfAborted();
            return push(input, options);
          };
          connection.offline = false;
          expect(await unlockVersions("password")).toBe(true);
          await until(() => expect(waiting).toHaveBeenCalled());
          await choose(discardVersion, edited);
          await pause();
          connect();
          await until(async () =>
            expect(await rows()).not.toContain(versionIdOf(edited))
          );
          expect(await textOnServer(edited)).toBe("original");
        });

        it("one can become an entry of its own, and the entry gets the server's text", async () => {
          await expect(choose(saveAsNewEntry, edited)).rejects.toThrow();
          await unlockVersions("password");
          const { id } = (await choose(saveAsNewEntry, edited)) as {
            id: string;
          };
          await reconnect();
          await until(() =>
            expect(texts()).toEqual(["locked edit", "locked entry", "original"])
          );
          expect(await textOnServer(edited)).toBe("original");
          await until(async () =>
            expect(await rows()).not.toContain(versionIdOf(edited))
          );
          expect(await textOnServer(id)).toBe("locked edit");
        });

        it("one stays discarded after a restart, and nothing keeps its text", async () => {
          await choose(discardVersion, edited);
          const row = await db.setAside.findOne(versionIdOf(edited)).exec();
          expect(row!.toMutableJSON().entry.ciphertext).toBeNull();
          await stopAccount();
          mocks.dispatch.mockClear();
          await startAccount(userId);
          await until(() => expect(listedIds()).toEqual([versionIdOf(added)]));
          expect(lockedEdits()).toBe(0);
          await expectDiscarded();
        });

        it("what is typed in the entry after that is synced", async () => {
          await unlockVersions("password");
          await choose(discardVersion, edited);
          await saveEntry({
            id: edited,
            plaintext: "typed again",
            prompt: null,
            baseContentId: versionIdOf(edited).split(":")[1],
          });
          expect(await countUnsynced()).toMatchObject({ edits: 1 });
          await reconnect();
          expect(await textOnServer(edited)).toBe("typed again");
          await until(async () =>
            expect(await rows()).not.toContain(versionIdOf(edited))
          );
        });

        it("the entry can still be deleted after that", async () => {
          await choose(discardVersion, edited);
          await trashEntry(edited);
          await deleteEntryForever(edited);
          await reconnect();
          expect(server.entries.get(edited)!.status).toBe("DELETED");
        });

        it("nothing is discarded if the text has synced since it was shown", async () => {
          await unlockVersions("password");
          const { id, entry } = await load(edited);
          await reconnect();
          await expect(discardVersion({ id, shown: entry })).rejects.toThrow(
            "changed"
          );
          expect(await load(edited)).toMatchObject({
            isSameText: true,
            entry: { isPending: false },
          });
          await choose(discardVersion, edited);
          expect(await textOnServer(edited)).toBe("locked edit");
          expect(await rows()).not.toContain(versionIdOf(edited));
        });
      });

      describe("after the server's version is in place", () => {
        beforeEach(async () => {
          await setAsideLockedEdits();
          await until(() => expect(texts()).toEqual(["original"]));
        });

        it("one can be discarded without its password", async () => {
          await choose(discardVersion, edited);
          expect(await rows()).toEqual([versionIdOf(added)]);
          expect(await textOnServer(edited)).toBe("original");
        });

        it("one can be used or become a new entry with its password only", async () => {
          for (const carryOut of [putInPlace, saveAsNewEntry]) {
            await expect(choose(carryOut, edited)).rejects.toThrow();
          }
          await unlockVersions("password");
          await choose(putInPlace, edited);
          const { id } = (await choose(saveAsNewEntry, added)) as {
            id: string;
          };
          await until(async () =>
            expect(await textOnServer(edited)).toBe("locked edit")
          );
          await until(async () =>
            expect(await textOnServer(id)).toBe("locked entry")
          );
          expect(await rows()).toEqual([]);
        });
      });
    });

    // The disk is full, or the tab is closed, at each write one after another.
    it.each([
      ["the first copy", "setAside", 1],
      ["the second copy", "setAside", 2],
      ["the note that the user has answered", "refused", 1],
      ["the server's version", "entries", 1],
    ])("loses nothing if %s can't be written", async (_, name, nth) => {
      let writes = 0;
      const missing = watchForLoss(
        (collection) => collection === name && ++writes === nth
      );
      await setAsideLockedEdits().catch(() => {});
      await until(() => expect(writes).toBeGreaterThanOrEqual(nth));
      expect(await findMissing()).toEqual([]);

      await stopAccount();
      await startAccount(userId);
      await until(() => expect(getJournalCache().loaded).toBe(true));
      await setAsideLockedEdits();
      await expectSetAside();
      expect(missing).toEqual([]);
    });
  });
});
