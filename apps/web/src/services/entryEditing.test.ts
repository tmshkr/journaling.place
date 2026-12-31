import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type EntryState, openEntry } from "./entryEditing";
import { forgetUnsaved, hasUnsaved, saveTyped } from "./unsaved";
import * as entries from "./sync/entries";
import { setNotReady, setReady } from "./sync/ready";
import {
  deleteElsewhere,
  dirtyIds,
  editElsewhere,
  failStorage,
  gate,
  onServer,
  openSyncedTab,
  read,
  setAsideTexts,
  until,
} from "./sync/testSetup";

vi.mock("./localForage", () => import("./sync/memoryStorage"));
const mocks = vi.hoisted(() => ({ dispatch: vi.fn(), userId: "me" }));
vi.mock("src/services/authClient", () => ({
  getAccountUser: () => ({ id: mocks.userId }),
}));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));

type Tab = Awaited<ReturnType<typeof openSyncedTab>>;
let tab: Tab;
let id: string;
const opened: { close(): unknown }[] = [];

/** Whether the app says that something typed isn't saved. */
const isWarning = () =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter(({ type }) => type === "network/setSaveFailed")
    .pop()?.payload ?? false;

/** Whether the browser would ask before it closes the tab. */
function asksBeforeClosing() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const textOf = async (entryId: string) => read(await tab.find(entryId));

/** An editor with an entry open, which hears of changes as the page does. */
function open(entryId: string | null) {
  let text = "";
  const states: EntryState[] = [];
  let isComposing = false;
  const entry = openEntry({
    id: entryId,
    readEditor: () => ({ plaintext: text, prompt: null }),
    showInEditor: (plaintext) => (text = plaintext),
    onStateChange: (state) => states.push(state),
    isComposing: () => isComposing,
  });
  opened.push(entry);
  const subscription = tab.db.entries.$.subscribe(() => entry.refresh());
  return {
    ...entry,
    states,
    setComposing: (composing: boolean) => (isComposing = composing),
    text: () => text,
    type(next: string) {
      text = next;
      entry.edited();
    },
    close() {
      subscription.unsubscribe();
      return entry.close();
    },
  };
}

beforeEach(async () => {
  vi.stubGlobal("window", new EventTarget());
  mocks.dispatch.mockClear();
  mocks.userId = "me";
  vi.spyOn(console, "error").mockImplementation(() => {});
  [id] = await onServer("original");
  tab = await openSyncedTab();
  setReady({ userId: "me", db: tab.db });
});

afterEach(async () => {
  forgetUnsaved();
  await Promise.all(opened.splice(0).map((entry) => entry.close()));
  setNotReady();
});

describe("openEntry", () => {
  it("shows the stored text, and saves an edit a second later", async () => {
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original"));
    expect(editor.states).toEqual(["editable"]);
    expect(await dirtyIds(tab.db)).toEqual([]);

    editor.type("edited");
    await until(async () => expect(await textOf(id)).toBe("edited"));
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("can be told to store what was just typed, at once", async () => {
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original"));
    editor.type("edited");
    expect(await saveTyped()).toEqual([]);
    expect(await textOf(id)).toBe("edited");
    expect(hasUnsaved()).toBe(false);

    failStorage("bulkWrite", (collection) => collection === "entries");
    editor.type("edited again");
    expect(await saveTyped()).toEqual([id]);
    expect(await textOf(id)).toBe("edited");
  });

  it("saves a new entry once, under the id it was given at the start", async () => {
    const editor = open(null);
    editor.type("one");
    await until(async () => expect(await textOf(editor.id)).toBe("one"));
    editor.type("one two");
    editor.close();
    await until(async () => expect(await textOf(editor.id)).toBe("one two"));
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("shows another device's edit if nothing is typed", async () => {
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original"));
    await editElsewhere(id, "theirs");
    await until(() => expect(editor.text()).toBe("theirs"));

    // It starts from their version now.
    editor.type("theirs and mine");
    editor.close();
    await until(async () => expect(await textOf(id)).toBe("theirs and mine"));
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("keeps unsaved typing, and sets another device's edit aside", async () => {
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original"));
    editor.type("mine");
    await editElsewhere(id, "theirs");
    await until(async () => expect(await textOf(id)).toBe("theirs"));
    await editor.refresh();
    expect(editor.text()).toBe("mine");

    await until(async () => expect(await textOf(id)).toBe("mine"));
    expect(editor.text()).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual(["theirs"]);
  });

  it("doesn't replace what is typed while another device's edit is loading", async () => {
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original"));
    const loading = gate();
    const { loadEntry } = entries;
    vi.spyOn(entries, "loadEntry").mockImplementationOnce(async (entryId) => {
      const stored = await loadEntry(entryId);
      await loading.wait();
      return stored;
    });
    await editElsewhere(id, "theirs");
    await loading.reached;
    editor.type("mine");
    loading.open();
    await editor.refresh();
    expect(editor.text()).toBe("mine");
  });

  it("tells when the entry is deleted elsewhere, keeping what was typed", async () => {
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original"));
    editor.type("typed too late");
    deleteElsewhere(id);

    await until(() => expect(editor.states).toEqual(["editable", "deleted"]));
    expect(await setAsideTexts(tab.db)).toEqual(["typed too late"]);
    expect(await tab.find(id)).toBeUndefined();
  });

  it("never saves an entry that can't be decrypted", async () => {
    const doc = await tab.db.entries.findOne(id).exec();
    const iv = Buffer.from(new Uint8Array(12)).toString("base64");
    await doc!.incrementalPatch({ iv });
    const before = await tab.find(id);

    const editor = open(id);
    await until(() => expect(editor.states).toEqual(["undecryptable"]));
    editor.type("typed over it");
    await editor.close();
    expect(await tab.find(id)).toEqual(before);
  });

  it("a slow first save can't create a second entry", async () => {
    const slowInsert = gate();
    const { entries: collection } = tab.db;
    const insert = collection.insertIfNotExists.bind(collection);
    vi.spyOn(collection, "insertIfNotExists").mockImplementationOnce(
      async (entry) => {
        await slowInsert.wait();
        return insert(entry);
      }
    );
    const editor = open(null);
    editor.type("first");
    await slowInsert.reached;
    editor.type("first second");
    const closed = editor.close();
    slowInsert.open();
    await closed;

    expect(await textOf(editor.id)).toBe("first second");
    expect(await tab.db.entries.find().exec()).toHaveLength(2);
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("doesn't change the text while a character is being composed", async () => {
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original"));
    editor.setComposing(true);
    await editElsewhere(id, "theirs");
    await until(async () => expect(await textOf(id)).toBe("theirs"));
    await editor.refresh();
    expect(editor.text()).toBe("original");

    editor.setComposing(false);
    await editor.refresh();
    expect(editor.text()).toBe("theirs");
  });

  it("doesn't save in the account that is opened next", async () => {
    const editor = open(null);
    editor.type("mine");
    setReady({ userId: "someone else", db: tab.db });
    editor.close();
    await until(() => expect(isWarning()).toBe(true));
    expect(await tab.find(editor.id)).toBeUndefined();
    expect(await setAsideTexts(tab.db)).toEqual([]);

    // Only when its own account is open again.
    setReady({ userId: "me", db: tab.db });
    await until(async () => expect(await textOf(editor.id)).toBe("mine"));
    expect(isWarning()).toBe(false);
  });
});

describe("a save that fails", () => {
  let isBroken: boolean;
  beforeEach(() => {
    isBroken = true;
    failStorage("bulkWrite", (name) => isBroken && name === "entries");
  });

  it("is tried again, with a warning until it succeeds", async () => {
    const editor = open(null);
    editor.type("kept");
    await until(() => expect(isWarning()).toBe(true));
    isBroken = false;
    await until(() => expect(isWarning()).toBe(false));
    expect(await textOf(editor.id)).toBe("kept");
  });

  it("is also tried again after the user has left the entry", async () => {
    const editor = open(null);
    editor.type("kept");
    const closed = editor.close();
    await until(() => expect(isWarning()).toBe(true));
    expect(asksBeforeClosing()).toBe(true);
    isBroken = false;
    await closed;
    expect(await textOf(editor.id)).toBe("kept");
    expect(isWarning()).toBe(false);
    expect(asksBeforeClosing()).toBe(false);
  });

  it("warns too when it has waited for the account for a while", async () => {
    isBroken = false;
    setNotReady();
    const editor = open(null);
    editor.type("typed early");
    const closed = editor.close();
    await until(() => expect(isWarning()).toBe(true));
    setReady({ userId: "me", db: tab.db });
    await closed;
    expect(await textOf(editor.id)).toBe("typed early");
    expect(isWarning()).toBe(false);
  });
});

describe("an entry that is left with a failed save, and opened again", () => {
  let isBroken: boolean;
  beforeEach(() => {
    isBroken = true;
    failStorage("bulkWrite", (name) => isBroken && name === "entries");
  });

  /** Types in the entry, and leaves it when the save has failed. */
  async function leaveUnsaved(text: string, entryId: string | null = id) {
    const editor = open(entryId);
    if (entryId) await until(() => expect(editor.text()).toBe("original"));
    editor.type(text);
    const closed = editor.close();
    await until(() => expect(isWarning()).toBe(true));
    return { id: editor.id, closed };
  }
  const expectAllSaved = () =>
    until(() => {
      expect(isWarning()).toBe(false);
      expect(asksBeforeClosing()).toBe(false);
    });
  /** Holds the next save back once it has reached the storage. */
  function holdNextSave() {
    const saving = gate();
    const { saveEntry } = entries;
    vi.spyOn(entries, "saveEntry").mockImplementationOnce(async (options) => {
      await saving.wait();
      return saveEntry(options);
    });
    return saving;
  }

  it("shows the unsaved text, and goes on from it", async () => {
    const { closed } = await leaveUnsaved("original, older");
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("original, older"));
    expect(editor.states).toEqual(["editable"]);
    await editor.refresh();
    expect(editor.text()).toBe("original, older");
    expect(isWarning()).toBe(true);

    isBroken = false;
    await closed;
    await expectAllSaved();
    expect(await textOf(id)).toBe("original, older");
    expect(editor.text()).toBe("original, older");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("ends with the newer text if that is saved first", async () => {
    const { closed } = await leaveUnsaved("older");
    const editor = open(id);
    editor.type("newer");
    isBroken = false;
    await editor.close();
    await closed;
    await expectAllSaved();
    expect(await textOf(id)).toBe("newer");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("ends with the newer text if the older one is saved first", async () => {
    await leaveUnsaved("older");
    const older = holdNextSave();
    isBroken = false;
    const editor = open(id);
    await older.reached;
    editor.type("newer");
    older.open();
    await until(async () => expect(await textOf(id)).toBe("older"));
    // The newer text isn't stored yet.
    expect(editor.text()).toBe("newer");
    expect(asksBeforeClosing()).toBe(true);

    await expectAllSaved();
    expect(await textOf(id)).toBe("newer");
    expect(editor.text()).toBe("newer");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("doesn't replace what was typed later in another tab", async () => {
    const { closed } = await leaveUnsaved("older");
    const { contentId } = (await tab.find(id))!;
    isBroken = false;
    await entries.saveEntry({
      id,
      plaintext: "newer",
      prompt: null,
      baseContentId: contentId,
    });
    await closed;
    await expectAllSaved();
    expect(await textOf(id)).toBe("newer");
    expect(await setAsideTexts(tab.db)).toEqual(["older"]);
  });

  it("stays on screen though another device's newer version arrives meanwhile", async () => {
    let isBlocked = false;
    const { saveEntry } = entries;
    vi.spyOn(entries, "saveEntry").mockImplementation(async (options) => {
      if (isBlocked) throw new Error("QuotaExceededError");
      return saveEntry(options);
    });
    isBroken = false;
    isBlocked = true;
    const { closed } = await leaveUnsaved("mine, older");
    await editElsewhere(id, "theirs, newer");
    await until(async () => expect(await textOf(id)).toBe("theirs, newer"));
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("mine, older"));

    isBlocked = false;
    await closed;
    await expectAllSaved();
    await editor.refresh();
    expect(editor.text()).toBe("mine, older");
    expect(await textOf(id)).toBe("mine, older");
    expect(await setAsideTexts(tab.db)).toEqual(["theirs, newer"]);
  });

  it("stays deleted if it's deleted for ever meanwhile", async () => {
    let isBlocked = true;
    const { saveEntry } = entries;
    vi.spyOn(entries, "saveEntry").mockImplementation(async (options) => {
      if (isBlocked) throw new Error("QuotaExceededError");
      return saveEntry(options);
    });
    isBroken = false;
    const { closed } = await leaveUnsaved("typed too late");
    const editor = open(id);
    deleteElsewhere(id);
    await until(async () => expect(await tab.find(id)).toBeUndefined());

    isBlocked = false;
    await closed;
    await expectAllSaved();
    expect(await tab.find(id)).toBeUndefined();
    expect(await setAsideTexts(tab.db)).toEqual(["typed too late"]);
    expect(editor.states).toEqual(["editable", "deleted"]);
  });

  it("creates a new entry whose first save failed only once", async () => {
    const left = await leaveUnsaved("older", null);
    const editor = open(left.id);
    await until(() => expect(editor.text()).toBe("older"));
    editor.type("older, newer");
    isBroken = false;
    await editor.close();
    await left.closed;
    await expectAllSaved();
    expect(await textOf(left.id)).toBe("older, newer");
    expect(await tab.db.entries.find().exec()).toHaveLength(2);
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("never shows or stores the text in another account", async () => {
    const { closed } = await leaveUnsaved("mine");
    isBroken = false;
    mocks.userId = "someone else";
    setReady({ userId: "someone else", db: tab.db });
    const theirs = open(id);
    await until(() => expect(theirs.text()).toBe("original"));
    await theirs.close();
    expect(await textOf(id)).toBe("original");
    expect(isWarning()).toBe(true);

    mocks.userId = "me";
    setReady({ userId: "me", db: tab.db });
    const editor = open(id);
    await until(() => expect(editor.text()).toBe("mine"));
    await closed;
    await expectAllSaved();
    expect(await textOf(id)).toBe("mine");
  });
});

it("adds no work to each key that is typed", async () => {
  const editor = open(null);
  editor.type("t");
  mocks.dispatch.mockClear();
  editor.type("te");
  editor.type("tex");
  expect(mocks.dispatch).not.toHaveBeenCalled();
  await editor.close();
});

it("asks before the tab is closed while something isn't saved", async () => {
  expect(asksBeforeClosing()).toBe(false);
  const editor = open(null);
  editor.type("text");
  expect(asksBeforeClosing()).toBe(true);
  await editor.close();
  expect(asksBeforeClosing()).toBe(false);
});
