// Changes the password with everything real but the server, the session and the
// browser's storage.
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createObjectId } from "../utils/objectId";
import { getJournalCache } from "./journal";
import * as keyring from "./keyring";
import { changePassword } from "./passwordChange";
import { startAccount, stopAccount } from "./sync/account";
import * as database from "./sync/database";
import { saveEntry } from "./sync/entries";
import type { Connection } from "./sync/fakeServer";
import { cryptoItems } from "./sync/memoryStorage";
import { setAside } from "./sync/setAside";
import {
  changePasswordElsewhere,
  deleteElsewhere,
  dirtyIds,
  editElsewhere,
  gate,
  key,
  newKey,
  onServer,
  read,
  server,
  setAsideTexts,
  textOnServer,
  until,
  untilClean,
  userId,
  writtenElsewhere,
} from "./sync/testSetup";
import { createText, forgetUnsaved, noteSaved, noteUnsaved } from "./unsaved";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  rpc: {} as { sync: unknown },
  session: { user: null as any },
  isConnected: true,
  refreshSession: vi.fn(),
}));
vi.mock("src/services/localForage", async () => ({
  ...(await import("./sync/memoryStorage")),
  journalStore: { clear: async () => {} },
}));
vi.mock("src/services/authClient", () => ({
  getSessionUser: () => mocks.session.user,
  refreshSession: mocks.refreshSession,
}));
vi.mock("src/services/rpc", () => ({
  rpc: mocks.rpc,
  resetRpc: async () => {},
  onConnectionChange(listener: (connected: boolean) => void) {
    listener(mocks.isConnected);
    return () => {};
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
let db: database.JournalDatabase;
/** The salts that this device has asked the server for, one for each try. */
let changes: string[];

const change = () => changePassword("password", "new password");
const actions = (type: string) =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter((action) => action.type === type)
    .map(({ payload }) => payload);
const passwordIsAskedFor = () =>
  actions("modal/setModal").some(({ name }) => name === "PasswordInput");
/** Whether the app says that it doesn't know, or undefined if it never did. */
const isUnknown = () => actions("network/setPasswordChangeUnknown").pop();
const texts = () =>
  Object.values(getJournalCache().journalsById)
    .map(({ plaintext }) => plaintext)
    .sort();
const write = async (plaintext: string, id = createObjectId()) => {
  await saveEntry({ id, plaintext, prompt: null, baseContentId: null });
  return id;
};
const storedKeys = () =>
  [...cryptoItems.keys()]
    .filter((name) => name.startsWith("keyring:"))
    .map((name) => name.replace("keyring:", ""));

/** Checks that the server and this device go on with the old password. */
function expectUnchanged(salt: string) {
  expect(server.salt).toBe(salt);
  expect(keyring.currentSalt()).toBe(salt);
  expect(storedKeys()).toEqual([salt]);
  expect([...cryptoItems.keys()]).not.toContainEqual(
    expect.stringContaining("pending:")
  );
}

beforeEach(async () => {
  vi.stubGlobal("window", Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal("document", { createElement: () => ({}) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  mocks.dispatch.mockClear();
  connection = {};
  mocks.isConnected = true;
  changes = [];
  const user = () => ({
    id: userId,
    salt: server.salt && Buffer.from(server.salt, "base64").toJSON(),
  });
  mocks.session.user = user();
  mocks.refreshSession.mockReset().mockImplementation(async () => {
    mocks.session.user = user();
    return true;
  });
  const api = () => server.connect(connection);
  mocks.rpc.sync = {
    pull: (...args) => (api().pull as any)(...args),
    push: (...args) => (api().push as any)(...args),
    changes: (...args) => (api().changes as any)(...args),
    changePassword: (input) => {
      changes.push(input.newSalt);
      return api().changePassword(input);
    },
  };
  const { openDatabase } = database;
  vi.spyOn(database, "openDatabase").mockImplementation(async (id) => {
    const opened = await openDatabase(id);
    if (id === userId) db = opened;
    return opened;
  });
});

afterEach(async () => {
  forgetUnsaved();
  await stopAccount();
  vi.useRealTimers();
});

/** Opens the account, and waits until everything is on this device. */
async function open(...entries: string[]) {
  const ids = await onServer(...entries);
  await startAccount(userId);
  await until(() => expect(getJournalCache().loaded).toBe(true));
  await until(() => expect(texts()).toEqual([...entries].sort()));
  return ids;
}

describe("changePassword", () => {
  it("encrypts every entry with the new key, on the server and here", async () => {
    const entries = Array.from({ length: 45 }, (_, i) => `text ${i}`);
    const ids = await open(...entries);
    const oldSalt = key.salt;
    const contentIds = ids.map((id) => server.entries.get(id)!.contentId);

    await change();

    expect(server.salt).not.toBe(oldSalt);
    expect(keyring.currentSalt()).toBe(server.salt);
    await until(() => expect(storedKeys()).toEqual([server.salt]));
    keyring.forgetKeys();
    await keyring.adoptKeyFor(server.salt!);
    expect(await Promise.all(ids.map(textOnServer))).toEqual(entries);
    const stored = await db.entries.find().exec();
    expect(
      (await Promise.all(stored.map((doc) => read(doc.toJSON())))).sort()
    ).toEqual([...entries].sort());
    expect(ids.map((id) => server.entries.get(id)!.contentId)).toEqual(
      contentIds
    );
    expect(passwordIsAskedFor()).toBe(false);
  });

  it("refuses the wrong password", async () => {
    await open("text");
    await expect(changePassword("wrong", "new password")).rejects.toThrow(
      "Incorrect password"
    );
    expectUnchanged(key.salt);
  });

  it("leaves out entries that have no text", async () => {
    const [deleted, kept] = await open("deleted", "kept");
    deleteElsewhere(deleted);
    const empty = await writtenElsewhere("");
    server.write({ ...empty, ciphertext: null, iv: null });
    await change();
    expect(await textOnServer(kept)).toBe("kept");
  });

  it("refuses if an entry can't be decrypted, because it couldn't be read any more", async () => {
    await open("text");
    const iv = Buffer.alloc(12).toString("base64");
    server.write({ ...(await writtenElsewhere("broken")), iv });
    await expect(change()).rejects.toThrow("can't be decrypted");
    expect(changes).toEqual([]);
    expectUnchanged(key.salt);
  });
});

describe("before the change", () => {
  /** Lets the time pass that changePassword() waits for. */
  async function afterWaiting(result: Promise<void>) {
    const settled = vi.fn();
    result.then(settled, settled);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(settled).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30_000 });
    return result;
  }
  const notSynced =
    "Some entries haven't synced yet. Try again when you're connected.";

  it("refuses while edits haven't synced", async () => {
    await open();
    connection.pushError = new Error("not now");
    await write("only here");
    await expect(afterWaiting(change())).rejects.toThrow(notSynced);
    expect(changes).toEqual([]);
    expectUnchanged(key.salt);
  });

  it("refuses while something typed isn't even saved", async () => {
    await open();
    noteUnsaved(createText({ userId, id: createObjectId() }));
    await expect(afterWaiting(change())).rejects.toThrow(notSynced);
    expect(changes).toEqual([]);
  });

  it("refuses without a connection", async () => {
    await open("text");
    mocks.isConnected = false;
    await expect(afterWaiting(change())).rejects.toThrow("connected");
    expect(changes).toEqual([]);
  });

  it("waits until everything is saved and synced", async () => {
    await open();
    const text = createText({ userId, id: createObjectId() });
    noteUnsaved(text);
    const result = change();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(changes).toEqual([]);
    await write("typed just before", text.id);
    noteSaved(text);
    await result;
    expect(await textOnServer(text.id)).toBe("typed just before");
  });

  it("refuses at once if the server doesn't take an entry", async () => {
    await open();
    server.maxCiphertextBytes = 10;
    await write("longer than that");
    await until(async () =>
      expect(await db.refused.find().exec()).toHaveLength(1)
    );
    await expect(change()).rejects.toThrow("Shorten or delete it");
    expect(changes).toEqual([]);
  });

  // It stays encrypted with an earlier password's key, which a change of the
  // current one doesn't touch.
  it("goes on if an edit only waits for an earlier password", async () => {
    await open();
    const id = createObjectId();
    const other = await newKey("earlier password");
    const edit = { ...(await writtenElsewhere("")), id, salt: other.salt };
    await db.entries.insert({ ...edit, dirty: true });
    await until(async () =>
      expect(await db.refused.findOne(id).exec()).not.toBeNull()
    );
    await change();
    expect(keyring.currentSalt()).toBe(server.salt);
    expect(await dirtyIds(db)).toEqual([id]);
    expect((await db.entries.findOne(id).exec())!.salt).toBe(other.salt);
  });
});

describe("while the change runs", () => {
  it("starts again from a new pull when the server says OUT_OF_DATE", async () => {
    const [id] = await open("text");
    connection.beforeChange = async () => {
      connection.beforeChange = undefined;
      await editElsewhere(id, "edited meanwhile");
    };
    await change();
    expect(changes).toHaveLength(2);
    expect(await textOnServer(id)).toBe("edited meanwhile");
    await until(() => expect(texts()).toEqual(["edited meanwhile"]));
  });

  it("gives up after 3 times, having changed nothing", async () => {
    const [id] = await open("text");
    let edits = 0;
    connection.beforeChange = () => editElsewhere(id, `edit ${++edits}`);
    await expect(change()).rejects.toThrow("keep changing");
    expect(changes).toHaveLength(3);
    expectUnchanged(key.salt);
    await until(() => expect(texts()).toEqual(["edit 3"]));
  });

  it("keeps what is written here, and sends it with the new key", async () => {
    const [id] = await open("text");
    const { contentId } = server.entries.get(id)!;
    let added = "";
    connection.beforeChange = async () => {
      added = await write("new entry");
      await saveEntry({
        id,
        plaintext: "edited",
        prompt: null,
        baseContentId: contentId,
      });
    };
    await change();
    await untilClean(db);
    expect(changes).toHaveLength(1);
    expect(await setAsideTexts(db)).toEqual([]);
    keyring.forgetKeys();
    await keyring.adoptKeyFor(server.salt!);
    expect(await textOnServer(id)).toBe("edited");
    expect(await textOnServer(added)).toBe("new entry");
  });

  it("stops if the password is changed elsewhere, and asks for that one", async () => {
    await open("text");
    connection.beforeChange = async () =>
      changePasswordElsewhere(await newKey("theirs"));
    await expect(change()).rejects.toThrow("already changed elsewhere");
    expect(server.salt).toBe(key.salt);
    expect(passwordIsAskedFor()).toBe(true);
    expect(cryptoItems.has(`keyring:${changes[0]}`)).toBe(false);
  });

  // Going on would replace that account's salt.
  it.each([null, "AAAAAAAAAAAAAAAAAAAAAA=="])(
    "stops if another account's session answers, with the salt %s",
    async (salt) => {
      await open();
      const { salt: mine } = key;
      server.salt = salt;
      await expect(change()).rejects.toThrow();
      expect(changes).toEqual([]);
      expect(server.salt).toBe(salt);
      expect(storedKeys()).toEqual([mine]);
    }
  );
});

describe("when the reply is lost", () => {
  it("uses the new key even if the server's reply is lost", async () => {
    const [id] = await open("text");
    connection.beforeChangeReply = () => {
      throw new Error("lost");
    };
    await change();
    expect(changes).toEqual([server.salt]);
    expect(keyring.currentSalt()).toBe(server.salt);
    await until(() => expect(texts()).toEqual(["text"]));
    expect(await textOnServer(id)).toBe("text");
  });

  it("says that it isn't known until the server answers again", async () => {
    await open("text");
    connection.beforeChangeReply = () => {
      connection.offline = true;
      throw new Error("lost");
    };
    const settled = vi.fn();
    const result = change().finally(settled);
    await until(() => expect(isUnknown()).toBe(true));
    // No other tab may drop it, and this one may be closed now.
    await keyring.dropUnusedKeys(new Set([key.salt]));
    expect(storedKeys()).toContain(server.salt);
    expect(settled).not.toHaveBeenCalled();

    connection.offline = false;
    window.dispatchEvent(new Event("online"));
    await result;
    expect(isUnknown()).toBe(false);
    expect(keyring.currentSalt()).toBe(server.salt);
  });

  it("asks again if the server didn't carry it out", async () => {
    const [id] = await open("text");
    connection.beforeChange = () => {
      connection.beforeChange = undefined;
      throw new Error("lost");
    };
    await change();
    expect(changes).toHaveLength(2);
    expect(new Set(changes).size).toBe(1);
    expect(await textOnServer(id)).toBe("text");
    expect(keyring.currentSalt()).toBe(server.salt);
  });

  it("stops asking once the user is signed out", async () => {
    await open("text");
    connection.beforeChangeReply = () => {
      connection.offline = true;
      throw new Error("lost");
    };
    const result = change().catch((error) => error);
    await until(() => expect(isUnknown()).toBe(true));
    mocks.session.user = null;
    window.dispatchEvent(new Event("online"));
    expect(await result).toBeInstanceOf(Error);
    expect(isUnknown()).toBe(false);
    expect(storedKeys()).toContain(server.salt);
  });
});

describe("what was encrypted with the old key", () => {
  const setAsideMine = async () =>
    setAside(db, { ...(await writtenElsewhere("mine")), dirty: true }, "edited");

  it("re-encrypts versions that were set aside", async () => {
    await open("text");
    await setAsideMine();
    connection.beforeChangeReply = async () => {
      // Only once the change is certain.
      const row = await db.setAside.findOne().exec();
      expect(row!.entry.salt).toBe(key.salt);
    };
    await change();
    await until(async () =>
      expect((await db.setAside.findOne().exec())!.entry.salt).toBe(server.salt)
    );
    expect(await setAsideTexts(db)).toEqual(["mine"]);
  });

  it("drops the old key only once no entry or set-aside version uses it", async () => {
    await open("text");
    await setAsideMine();
    const oldSalt = key.salt;
    connection.beforeChangeReply = async () => {
      await write("written during the change");
    };
    // The entry isn't synced until this device hears of it.
    const push = gate();
    connection.beforePushReply = push.wait;
    await change();
    await push.reached;
    expect(storedKeys()).toContain(oldSalt);
    push.open();
    await until(() => expect(storedKeys()).toEqual([server.salt]));
    expect(await dirtyIds(db)).toEqual([]);
    expect(await setAsideTexts(db)).toEqual(["mine"]);
  });
});
