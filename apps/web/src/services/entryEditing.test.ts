import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type EntryState, openEntry } from "./entryEditing";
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
const session = vi.hoisted(() => ({ user: { id: "me" } }));
vi.mock("src/services/authClient", () => ({
  getSessionUser: () => session.user,
}));

type Tab = Awaited<ReturnType<typeof openSyncedTab>>;
let tab: Tab;
let id: string;
const opened: { close(): void }[] = [];

const textOf = async (entryId: string) => read(await tab.find(entryId));
const pause = (time: number) =>
  new Promise((resolve) => setTimeout(resolve, time));

/** An editor with an entry open, which hears of changes as the page does. */
function open(entryId: string | null) {
  let text = "";
  const states: EntryState[] = [];
  const onSaveFailed = vi.fn();
  const onSaved = vi.fn();
  const entry = openEntry({
    id: entryId,
    readEditor: () => ({ plaintext: text, prompt: null }),
    showInEditor: (plaintext) => (text = plaintext),
    onStateChange: (state) => states.push(state),
    onSaved,
    onSaveFailed,
  });
  opened.push(entry);
  const subscription = tab.db.entries.$.subscribe(() => entry.refresh());
  return {
    ...entry,
    states,
    onSaved,
    onSaveFailed,
    text: () => text,
    type(next: string) {
      text = next;
      entry.edited();
    },
    close() {
      subscription.unsubscribe();
      entry.close();
    },
  };
}

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  [id] = await onServer("original");
  tab = await openSyncedTab();
  setReady(tab.db);
});

afterEach(async () => {
  opened.splice(0).forEach((entry) => entry.close());
  // Closing an editor saves what it still has.
  await pause(50);
  setNotReady();
  session.user = { id: "me" };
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
    await pause(50);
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
    await pause(50);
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
    editor.close();
    await pause(50);
    expect(await tab.find(id)).toEqual(before);
  });

  it("doesn't save in the account that signs in next", async () => {
    const editor = open(null);
    editor.type("mine");
    session.user = { id: "someone else" };
    editor.close();
    await pause(50);
    expect(await tab.find(editor.id)).toBeUndefined();
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("goes on trying to save when that fails", async () => {
    const editor = open(null);
    let isBroken = true;
    failStorage("bulkWrite", (name) => isBroken && name === "entries");
    editor.type("kept");
    await until(() => expect(editor.onSaveFailed).toHaveBeenCalled());
    isBroken = false;
    await until(() => expect(editor.onSaved).toHaveBeenCalled());
    expect(await textOf(editor.id)).toBe("kept");
  });
});
