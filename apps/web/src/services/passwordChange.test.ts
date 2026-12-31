// Changes the password with everything real but the server, the session and the
// browser's storage.
import "fake-indexeddb/auto";
import { ORPCError } from "@orpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createObjectId } from "../utils/objectId";
import { deriveKey } from "./cipher";
import * as journal from "./crypto";
import { getJournalCache } from "./journal";
import {
  dismissNotice,
  openPasswordChanges,
  passwordChangeState,
} from "./passwordChangeRecords";
import { saltText } from "./serverSalt";
import { canDecrypt } from "./keyCheck";
import * as keyring from "./keyring";
import passwordChange, { passwordNotices } from "../store/passwordChange";
import { changePassword, UntoldRefusalError } from "./passwordChange";
import { startAccount } from "./sync/account";
import * as database from "./sync/database";
import { saveEntry } from "./sync/entries";
import type { Connection } from "./sync/fakeServer";
import { cryptoItems, cryptoStore } from "./sync/memoryStorage";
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
  connectionListeners: new Set<(connected: boolean) => void>(),
  isTooLarge: null as null | ((entries: unknown[]) => boolean),
  refreshSession: vi.fn(),
}));
// Dropping a key looks through the databases of all accounts, which here are
// those of every earlier test. That can take seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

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
    mocks.connectionListeners.add(listener);
    listener(mocks.isConnected);
    return () => void mocks.connectionListeners.delete(listener);
  },
}));
vi.mock("src/services/passwordChangeSize", async (importActual) => {
  const actual = await importActual<typeof import("./passwordChangeSize")>();
  return {
    isTooLarge: (entries: { ciphertext: string }[]) =>
      (mocks.isTooLarge ?? actual.isTooLarge)(entries),
  };
});
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock("src/pages/_app", () => ({ queryClient: { setQueryData: vi.fn() } }));
vi.mock("quill", () => ({
  default: class {
    setContents() {
      throw new Error("Not a Delta");
    }
  },
}));

const { closeJournal, unlockAgain } = journal;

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
const states = () =>
  mocks.dispatch.mock.calls.reduce(
    (states, [action]) => [
      ...states,
      passwordChange(states[states.length - 1], action),
    ],
    [passwordChange(undefined, { type: "init" })]
  );
/** What the app tells whoever is signed in now. */
const notices = () => {
  const user = mocks.session.user;
  const state = states().pop()!;
  const serverSalt = saltText(user);
  return passwordNotices({ ...state, userId: user.id, serverSalt });
};
const told = () => notices().map(({ status }) => status);
const refusal = () => notices()[0]?.changes[0].refusal;
/** Everything that a change was doing, one after the other. */
const steps = () =>
  states()
    .map(({ running }) => running?.step)
    .filter((step, index, all) => step && step !== all[index - 1]);
const step = () => states().pop()!.running?.step;
const records = () =>
  [...cryptoItems.entries()]
    .filter(([name]) => name.startsWith("change:"))
    .map(([, change]) => change as keyring.PasswordChange);
/** What another account's session answers, whoever asks. */
function signInAsAnother() {
  const salt = Buffer.alloc(16, 7).toJSON();
  mocks.session.user = { id: "b".repeat(24), salt };
  mocks.refreshSession.mockImplementation(async () => true);
}
function setConnected(connected: boolean) {
  mocks.isConnected = connected;
  mocks.connectionListeners.forEach((listener) => listener(connected));
}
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
  expect(records().filter(({ refusal }) => !refusal)).toEqual([]);
}

beforeEach(async () => {
  vi.stubGlobal("window", Object.assign(new EventTarget(), { crypto }));
  vi.stubGlobal("document", { createElement: () => ({}) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  mocks.dispatch.mockClear();
  connection = {};
  mocks.isConnected = true;
  mocks.connectionListeners.clear();
  mocks.isTooLarge = null;
  changes = [];
  const user = () => ({
    id: userId,
    salt: server.salt && Buffer.from(server.salt, "base64").toJSON(),
  });
  mocks.session.user = user();
  mocks.refreshSession.mockReset().mockImplementation(async () => {
    if (connection.offline) return false;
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
    getKeyCheck: () => api().getKeyCheck(),
    addKeyCheck: (input) => api().addKeyCheck(input),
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
  await closeJournal();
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

  it("encrypts every entry if the server sends smaller pages", async () => {
    server.maxPage = 2;
    const ids = await open("one", "two", "three");
    await change();
    await until(() => expect(keyring.currentSalt()).toBe(server.salt));
    expect(await Promise.all(ids.map(textOnServer))).toEqual([
      "one",
      "two",
      "three",
    ]);
  });

  it("has the server check passwords against the new one", async () => {
    await open("text");
    await change();
    const salt = new Uint8Array(Buffer.from(server.salt!, "base64"));
    const isRight = async (password: string) =>
      canDecrypt(await deriveKey(password, salt), server.keyCheck!);
    expect(await isRight("new password")).toBe(true);
    expect(await isRight("password")).toBe(false);
  });

  it("tells how far it is, and that the password was changed", async () => {
    await open("text");
    await change();
    expect(steps()).toEqual(["checking", "syncing", "encrypting", "sending", "confirmed"]);
    expect(step()).toBeUndefined();
    expect(told()).toEqual(["changed"]);
  });

  it("keeps the user from logging out until it's over", async () => {
    await open("text");
    expect(await passwordChangeState()).toBe("none");
    const changing = change();
    expect(await passwordChangeState()).toBe("running");
    await changing;
    await until(async () =>
      expect(await passwordChangeState()).toBe("none")
    );
  });

  it("refuses the wrong password", async () => {
    await open("text");
    await expect(changePassword("wrong", "new password")).rejects.toThrow(
      "Incorrect password"
    );
    expectUnchanged(key.salt);
    expect(told()).toEqual([]);
  });

  it("doesn't call the password incorrect while there is no key to check it", async () => {
    await open("text");
    keyring.unsetCurrentKey();
    await expect(change()).rejects.toThrow("still opening your journal");
  });

  it("says why it can't be done without a session of the account", async () => {
    await open("text");
    // It has expired, or another account has signed in.
    mocks.session.user = null;
    const error = await change().catch((error) => error);
    expect(error).toBeInstanceOf(UntoldRefusalError);
    expect(error.message).toBe(
      "Your password wasn't changed. You aren't signed in to this account any more."
    );
    expect(changes).toEqual([]);
    expectUnchanged(key.salt);
  });

  it("refuses more than one message can carry, before the key is stored", async () => {
    await open("text");
    mocks.isTooLarge = () => true;
    await expect(change()).rejects.toThrow("Delete entries");
    expect(changes).toEqual([]);
    expectUnchanged(key.salt);
  });

  it("refreshes the session when the server says that there is none", async () => {
    await open("text");
    connection.beforeChange = () => {
      throw new ORPCError("UNAUTHORIZED");
    };
    mocks.refreshSession.mockClear();
    await expect(change()).rejects.toThrow();
    expect(mocks.refreshSession).toHaveBeenCalled();
    expect(told()).toEqual(["unchanged"]);
  });

  it("forgets how an earlier one failed when another is made", async () => {
    await open("text");
    mocks.isTooLarge = () => true;
    await expect(change()).rejects.toThrow("Delete entries");
    const [earlier] = records();
    await expect(change()).rejects.toThrow("Delete entries");
    expect(records()).toHaveLength(1);
    expect(records()[0].salt).not.toBe(earlier.salt);
  });

  it("says so itself if a refusal can't be stored", async () => {
    await open("text");
    vi.spyOn(cryptoStore, "setItem").mockImplementation(async (name) => {
      if (name.startsWith("change:")) throw new Error("QuotaExceededError");
    });
    const error = await change().catch((error) => error);
    expect(error).toBeInstanceOf(UntoldRefusalError);
    expect(error.message).toBe(
      "Your password wasn't changed. Something went wrong. Try again."
    );
    expect(told()).toEqual([]);
    expect(changes).toEqual([]);
    expectUnchanged(key.salt);
  });

  it("says so itself if a refusal can only be stored in part", async () => {
    await open("text");
    connection.beforeChange = () => {
      vi.spyOn(cryptoStore, "setItem").mockRejectedValue(new Error("full"));
      throw new ORPCError("BAD_REQUEST");
    };
    await expect(change()).rejects.toBeInstanceOf(UntoldRefusalError);
    // Or it would say that the change may still go through.
    expect(told()).toEqual([]);
    expectUnchanged(key.salt);
  });

  it("says so itself if the session has another salt by then", async () => {
    await open("text");
    mocks.isTooLarge = () => {
      server.salt = Buffer.alloc(16, 5).toString("base64");
      const salt = Buffer.alloc(16, 5).toJSON();
      mocks.session.user = { ...mocks.session.user, salt };
      return true;
    };
    const error = await change().catch((error) => error);
    expect(error).toBeInstanceOf(UntoldRefusalError);
    expect(error.message).toContain("Delete entries");
    expect(told()).toEqual([]);
  });

  it("isn't refused because the key can't be looked for afterwards", async () => {
    await open("text");
    vi.spyOn(journal, "unlockAgain").mockRejectedValueOnce(new Error("broken"));
    await change();
    expect(told()).toEqual(["changed"]);
    expect(records()).toMatchObject([{ salt: server.salt }]);
    expect(records()[0].refusal).toBeUndefined();
  });

  it("isn't refused because the confirmation can't be stored", async () => {
    await open("text");
    connection.beforeChangeReply = () => {
      vi.spyOn(cryptoStore, "setItem").mockRejectedValueOnce(new Error("full"));
    };
    await change();
    expect(told()).toEqual(["changed"]);
  });

  it("is confirmed, though the connection is lost before the session is loaded", async () => {
    await open("text");
    connection.beforeChangeReply = () => {
      connection.offline = true;
    };
    const result = change();
    await until(() => expect(step()).toBe("confirmed"));
    setConnected(false);
    await until(() => expect(told()).toEqual(["changed"]));
    expect(step()).toBe("confirmed");
    // Also after a reload, for which nothing is running.
    expect(records()).toMatchObject([{ isConfirmed: true }]);

    connection.offline = false;
    setConnected(true);
    window.dispatchEvent(new Event("online"));
    await result;
    expect(told()).toEqual(["changed"]);
    expect(keyring.currentSalt()).toBe(server.salt);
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
    const broken = await writtenElsewhere("broken");
    server.write({ ...broken, iv });
    await expect(change()).rejects.toThrow("Trash");
    expect(told()).toEqual(["unchanged"]);
    expect(refusal()).toEqual({
      entryId: broken.id,
      reason: expect.stringContaining("can't be decrypted"),
    });
    expect(changes).toEqual([]);
    expectUnchanged(key.salt);
  });
});

describe("before the change", () => {
  /** Lets the time pass that changePassword() waits for. */
  async function afterWaiting(result: Promise<void>) {
    const settled = vi.fn();
    result.then(settled, settled);
    // Until it waits before it looks again. On a busy machine that can take a
    // while, and its time only starts shortly before.
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    await until(() =>
      expect(timeouts).toHaveBeenCalledWith(expect.any(Function), 250)
    );
    timeouts.mockRestore();
    expect(settled).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30_000 });
    return result;
  }
  const notSynced = "Some entries haven't synced yet.";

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

  it("refuses at once without a connection", async () => {
    await open("text");
    setConnected(false);
    const started = Date.now();
    await expect(change()).rejects.toThrow("There's no connection");
    expect(Date.now() - started).toBeLessThan(2000);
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
    const id = await write("longer than that");
    await until(async () =>
      expect(await db.refused.find().exec()).toHaveLength(1)
    );
    await expect(change()).rejects.toThrow("Shorten it");
    expect(refusal()).toMatchObject({ entryId: id });
    expect(changes).toEqual([]);
  });

  it.each(["BAD_REQUEST", "NOT_FOUND"] as const)(
    "doesn't say to shorten an entry that is refused as %s",
    async (reason) => {
      await open();
      connection.pushError = new Error("not now");
      const id = await write("refused");
      await db.refused.insert({ id, reason, base: null, server: null });
      const error = await change().catch((error) => error);
      expect(error.message).toContain("Copy its text into a new entry");
      expect(error.message).not.toContain("Shorten");
      expect(refusal()).toMatchObject({ entryId: id });
    }
  );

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
    await expect(change()).rejects.toThrow("already been changed");
    expect(told()).toEqual([]);
    expect(records()).toEqual([]);
    expect(server.salt).toBe(key.salt);
    expect(passwordIsAskedFor()).toBe(true);
  });

  // Going on would replace that account's salt.
  it.each([null, "AAAAAAAAAAAAAAAAAAAAAA=="])(
    "stops if another account's session answers, with the salt %s",
    async (salt) => {
      await open();
      server.salt = salt;
      await expect(change()).rejects.toThrow();
      expect(changes).toEqual([]);
      expect(server.salt).toBe(salt);
      // The other account has signed in on this device.
      await until(() => expect(storedKeys()).toEqual([]));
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

  it("doesn't take an internal error for a refusal", async () => {
    await open("text");
    connection.beforeChangeReply = () => {
      throw new ORPCError("INTERNAL_SERVER_ERROR");
    };
    await change();
    expect(told()).toEqual(["changed"]);
    expect(keyring.currentSalt()).toBe(server.salt);
  });

  it("says that it isn't known until the server answers again", async () => {
    await open("text");
    connection.beforeChangeReply = () => {
      connection.offline = true;
      throw new Error("lost");
    };
    const settled = vi.fn();
    const result = change().finally(settled);
    await until(() => expect(told()).toEqual(["unknown"]));
    // No other tab may drop it, and this one may be closed now.
    await keyring.dropUnusedKeys(new Set([key.salt]));
    expect(storedKeys()).toContain(server.salt);
    expect(settled).not.toHaveBeenCalled();

    connection.offline = false;
    window.dispatchEvent(new Event("online"));
    await result;
    expect(told()).toEqual(["changed"]);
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
    await until(() => expect(told()).toEqual(["unknown"]));
    mocks.session.user = null;
    window.dispatchEvent(new Event("online"));
    expect(await result).toBeInstanceOf(Error);
    // It's found out once the same user signs in again.
    expect(records()).toHaveLength(1);
    expect(storedKeys()).toContain(server.salt);
  });

  it("says that it isn't known as soon as the connection is lost", async () => {
    await open("text");
    const reply = gate();
    connection.beforeChangeReply = reply.wait;
    const result = change();
    await reply.reached;
    expect(step()).toBe("sending");
    expect(told()).toEqual([]);
    setConnected(false);
    expect(told()).toEqual(["unknown"]);
    setConnected(true);
    expect(told()).toEqual(["unknown"]);
    reply.open();
    await result;
    expect(told()).toEqual(["changed"]);
  });

  it("ends if the session is over when it's asked", async () => {
    await open("text");
    connection.beforeChangeReply = () => {
      throw new Error("lost");
    };
    mocks.refreshSession.mockImplementation(async () => {
      mocks.session.user = null;
      return true;
    });
    await expect(change()).rejects.toThrow();
    expect(mocks.refreshSession).toHaveBeenCalled();
  });

  describe("and the first request may still be carried out", () => {
    /** Loses the first request, and returns what carries it out later on. */
    function delayFirstRequest() {
      const sync = mocks.rpc.sync as any;
      const send = sync.changePassword;
      const late = {
        isLost: false,
        carryOut: async (): Promise<unknown> => undefined,
      };
      sync.changePassword = async (input) => {
        sync.changePassword = send;
        late.isLost = true;
        late.carryOut = () => send(input);
        throw new Error("lost");
      };
      return late;
    }

    it("asks for the salt again if the next try loses the connection too", async () => {
      await open("text");
      const late = delayFirstRequest();
      let pulls = 0;
      connection.beforePull = async () => {
        // This starts the next try.
        if (!late.isLost || ++pulls !== 1) return;
        await late.carryOut();
        throw new Error("lost again");
      };
      await change();
      expect(pulls).toBeGreaterThan(0);
      expect(told()).toEqual(["changed"]);
      expect(keyring.currentSalt()).toBe(server.salt);
    });

    /** Gives up, with a request that can still be carried out. */
    async function giveUp() {
      const late = delayFirstRequest();
      connection.beforeChange = () => {
        throw new Error("lost");
      };
      await expect(change()).rejects.toThrow("isn't certain");
      connection.beforeChange = undefined;
      return late;
    }

    it("never says that it wasn't changed, and notices it later", async () => {
      await open("text");
      const oldSalt = server.salt;
      const late = await giveUp();
      expect(server.salt).toBe(oldSalt);
      expect(told()).toEqual(["unknown"]);

      await late.carryOut();
      await until(() => expect(told()).toEqual(["changed"]));
      expect(keyring.currentSalt()).toBe(server.salt);
      expect(passwordIsAskedFor()).toBe(false);
    });

    it("turns into a change though the user dismissed it, and only once", async () => {
      await open("text");
      const late = await giveUp();
      await dismissNotice(notices()[0]);
      expect(told()).toEqual([]);
      await late.carryOut();
      await until(() => expect(told()).toEqual(["changed"]));
      await dismissNotice(notices()[0]);
      expect(told()).toEqual([]);
      await unlockAgain();
      expect(told()).toEqual([]);
    });

    it.each(["first", "second"])(
      "allows another change, and tells if the %s one is carried out",
      async (which) => {
        const [id] = await open("text");
        const late = [await giveUp(), await giveUp()];
        expect(told()).toEqual(["unknown"]);
        expect(notices()[0].changes).toHaveLength(2);

        if (which === "second") late.reverse();
        await late[0].carryOut();
        const { salt } = server;
        await until(() => expect(told()).toEqual(["changed"]));
        // It can't say which of the new passwords it is.
        expect(notices()[0].changes[0].isOneOfSeveral).toBe(true);
        await expect(late[1].carryOut()).rejects.toMatchObject({
          data: { reason: "STALE_KEY" },
        });
        expect(server.salt).toBe(salt);
        expect(records().map(({ salt }) => salt)).toEqual([salt]);
        expect(await textOnServer(id)).toBe("text");
      }
    );

    it("knows which password it is once the server has confirmed another", async () => {
      await open("text");
      await giveUp();
      await change();
      expect(told()).toEqual(["changed"]);
      expect(notices()[0].changes).toHaveLength(1);
      expect(notices()[0].changes[0].isOneOfSeveral).toBe(false);
    });

    it("goes by no clock", async () => {
      await open("text");
      const day = 24 * 60 * 60_000;
      const now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"], now: now + day });
      await giveUp();
      vi.setSystemTime(now);
      await unlockAgain();
      expect(told()).toEqual(["unknown"]);
      await change();
      expect(told()).toEqual(["changed"]);
      vi.setSystemTime(now + 30 * day);
      await unlockAgain();
      expect(told()).toEqual(["changed"]);
    });
  });
});

describe("when another account signs in during the request", () => {
  it.each(["arrives", "is lost"])(
    "tells it nothing, and keeps the change, if the reply %s",
    async (reply) => {
      await open("text");
      const mine = mocks.session.user;
      const replying = gate();
      connection.beforeChangeReply = async () => {
        await replying.wait();
        if (reply === "is lost") throw new Error("lost");
      };
      const result = change().catch((error) => error);
      await replying.reached;
      const { salt } = server;
      signInAsAnother();
      await closeJournal();
      expect(told()).toEqual([]);
      // What a connection with the new session would answer.
      connection.beforePull = () => {
        server.salt = Buffer.alloc(16, 7).toString("base64");
      };
      replying.open();
      await result;

      expect(states().pop()!.running).toBeNull();
      expect(told()).toEqual([]);
      expect(records()).toMatchObject([{ userId, salt }]);
      await keyring.dropUnusedKeys(new Set());
      expect(storedKeys()).toContain(salt);

      // Once the first one is back.
      server.salt = salt;
      mocks.session.user = {
        ...mine,
        salt: Buffer.from(salt!, "base64").toJSON(),
      };
      await openPasswordChanges({ onNewKey() {} });
      expect(told()).toEqual(["changed"]);
    }
  );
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

  it("re-encrypts set-aside versions though an edit can't be synced", async () => {
    await open("text");
    await setAsideMine();
    const id = createObjectId();
    const other = await newKey("earlier password");
    const edit = { ...(await writtenElsewhere("")), id, salt: other.salt };
    await db.entries.insert({ ...edit, dirty: true });
    await until(async () =>
      expect(await db.refused.findOne(id).exec()).not.toBeNull()
    );
    await change();
    await until(async () =>
      expect((await db.setAside.findOne().exec())!.entry.salt).toBe(server.salt)
    );
  });
});
