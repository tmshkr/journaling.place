import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushRow } from "common/sync/schemas.ts";
import { createObjectId } from "../../utils/objectId";
import { openEntry } from "../entryEditing";
import * as keyring from "../keyring";
import { forgetUnsaved } from "../unsaved";
import type { LocalEntry, SetAsideReason } from "./database";
import { deleteEntryForever, saveEntry, trashEntry } from "./entries";
import { cryptoItems } from "./memoryStorage";
import { setNotReady, setReady } from "./ready";
import {
  ChangedMeanwhileError,
  discardVersion,
  loadVersion,
  saveAsNewEntry,
  useThisVersion as putInPlace,
  type VersionToReview,
} from "./review";
import { isGivenUp, markDiscarded, setAside } from "./setAside";
import {
  deleteElsewhere,
  editElsewhere,
  failOnce,
  failStorage,
  key,
  makeCurrent,
  newKey,
  onServer,
  openSyncedTab,
  openTab,
  read,
  setAsideTexts,
  textOnServer,
  until,
  untilClean,
  writtenElsewhere,
} from "./testSetup";

vi.mock("../localForage", () => import("./memoryStorage"));
vi.mock("src/services/authClient", () => ({
  getAccountUser: () => ({ id: "me" }),
}));
vi.mock("src/store", () => ({ store: { dispatch: vi.fn() } }));

type Tab = Awaited<ReturnType<typeof openTab>>;
let tab: Tab;

const prompt = { id: createObjectId(), text: "What made you laugh?" };
const textOf = async (id: string) => read(await tab.find(id));
const allEntries = async () =>
  (await tab.db.entries.find().exec()).map((doc) => doc.toMutableJSON());

/** Sets a version of an entry aside, and returns that version's id. */
async function setAsideText(
  entryId: string,
  text: string,
  {
    reason = "edited",
    ...fields
  }: Partial<LocalEntry> & { reason?: SetAsideReason } = {}
) {
  const written = await writtenElsewhere(text, { id: entryId, ...fields });
  await setAside(tab.db, { ...written, dirty: true }, reason);
  return `${entryId}:${written.contentId}`;
}

/** What the dialog shows, and passes on with the user's choice. */
async function show(id: string) {
  const version = (await loadVersion(id)) as VersionToReview;
  expect(version).not.toBeNull();
  return { version, choice: { id, shown: version.entry } };
}

beforeEach(async () => {
  vi.stubGlobal("window", new EventTarget());
  vi.spyOn(console, "error").mockImplementation(() => {});
  tab = await openTab();
  setReady({ userId: "me", db: tab.db });
});

afterEach(() => {
  forgetUnsaved();
  setNotReady();
});

describe("a version that was set aside", () => {
  it("is shown with the text that the entry has", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine", { prompt });
    expect((await show(id)).version).toMatchObject({
      id,
      reason: "edited",
      prompt,
      text: "mine",
      problem: null,
      canUse: true,
      entry: { text: "theirs", status: "ACTIVE", isUnsaved: false },
    });
    expect(await loadVersion("another")).toBeNull();
  });

  it("is dated by its typing, and not by a later change of status", async () => {
    const typedAt = "2026-01-02T03:04:05.000Z";
    const entryId = createObjectId();
    await saveEntry({
      id: entryId,
      plaintext: "theirs",
      prompt: null,
      baseContentId: null,
      typedAt,
    });
    await trashEntry(entryId);
    const { version } = await show(await setAsideText(entryId, "mine"));
    expect(version.entry!.typedAt).toBe(Date.parse(typedAt));
  });

  it("using my version saves it as a new edit, and sets nothing aside", async () => {
    const entryId = await tab.create("theirs");
    const before = (await tab.find(entryId))!;
    const id = await setAsideText(entryId, "mine");

    await putInPlace((await show(id)).choice);

    const after = (await tab.find(entryId))!;
    expect(await textOf(entryId)).toBe("mine");
    expect(after).toMatchObject({ status: "ACTIVE", dirty: true });
    expect([before.contentId, id.split(":")[1]]).not.toContain(after.contentId);
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("saving as a new entry keeps the prompt and gives it a new id", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine", {
      prompt,
      status: "TRASHED",
      trashedAt: new Date().toISOString(),
    });

    const { id: newId } = await saveAsNewEntry((await show(id)).choice);

    expect(newId).toMatch(/^[0-9a-f]{24}$/);
    expect(newId).not.toBe(entryId);
    expect(await tab.find(newId)).toMatchObject({
      prompt,
      status: "ACTIVE",
      trashedAt: null,
      version: 0,
      dirty: true,
    });
    expect(await textOf(newId)).toBe("mine");
    expect(await textOf(entryId)).toBe("theirs");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("offers only a new entry or discarding when the original was deleted", async () => {
    const entryId = await tab.create("theirs", { status: "TRASHED" });
    const id = await setAsideText(entryId, "mine", { reason: "deleted" });
    await deleteEntryForever(entryId);

    const { version, choice } = await show(id);
    expect(version).toMatchObject({ entry: null, text: "mine", canUse: false });
    await expect(putInPlace(choice)).rejects.toThrow();
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);

    expect(await textOf((await saveAsNewEntry(choice)).id)).toBe("mine");
    expect(await tab.find(entryId)).toMatchObject({ status: "DELETED" });
  });

  it("stays in the trash with its entry", async () => {
    const entryId = await tab.create("theirs");
    await trashEntry(entryId);
    const id = await setAsideText(entryId, "mine");
    await putInPlace((await show(id)).choice);
    expect(await tab.find(entryId)).toMatchObject({ status: "TRASHED" });
    expect(await textOf(entryId)).toBe("mine");
  });

  it("is gone once it's discarded, and can be set aside again", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const row = (await tab.db.setAside.findOne(id).exec())!.toMutableJSON();
    await discardVersion((await show(id)).choice);
    expect(await setAsideTexts(tab.db)).toEqual([]);
    expect(await textOf(entryId)).toBe("theirs");

    await setAside(tab.db, row.entry, "edited");
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
  });
});

describe("if something changed since it was shown", () => {
  const choices = { putInPlace, saveAsNewEntry, discardVersion };
  const changes = {
    "the entry's text": (entryId: string) => tab.edit(entryId, "newer"),
    "the entry's status": (entryId: string) => trashEntry(entryId),
    async "the entry's deletion"(entryId: string) {
      await trashEntry(entryId);
      await deleteEntryForever(entryId);
    },
  };
  for (const [choiceName, choose] of Object.entries(choices)) {
    for (const [changeName, change] of Object.entries(changes)) {
      it(`${choiceName} does nothing after ${changeName}`, async () => {
        const entryId = await tab.create("theirs");
        const id = await setAsideText(entryId, "mine");
        const { choice } = await show(id);
        await change(entryId);
        const before = await allEntries();

        await expect(choose(choice)).rejects.toBeInstanceOf(
          ChangedMeanwhileError
        );
        expect(await allEntries()).toEqual(before);
        expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
      });
    }

    it(`${choiceName} does nothing if another tab has settled it`, async () => {
      const entryId = await tab.create("theirs");
      const id = await setAsideText(entryId, "mine");
      const { choice } = await show(id);
      await discardVersion(choice);
      const before = await allEntries();
      await expect(choose(choice)).rejects.toBeInstanceOf(
        ChangedMeanwhileError
      );
      expect(await allEntries()).toEqual(before);
    });
  }

  // Only the write itself can notice.
  it("doesn't replace a text that is stored during the choice", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const { choice } = await show(id);
    const { encryptEntry } = keyring;
    vi.spyOn(keyring, "encryptEntry").mockImplementationOnce(async (text) => {
      await tab.edit(entryId, "newer");
      return encryptEntry(text);
    });
    await expect(putInPlace(choice)).rejects.toBeInstanceOf(
      ChangedMeanwhileError
    );
    expect(await textOf(entryId)).toBe("newer");
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
  });
});

describe("a choice that is interrupted or repeated", () => {
  it("keeps the version if the entry can't be stored", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const { choice } = await show(id);
    for (const choose of [putInPlace, saveAsNewEntry]) {
      const lost = failOnce("bulkWrite", (name) => name === "entries");
      await expect(choose(choice)).rejects.toThrow();
      expect(lost.hasFailed()).toBe(true);
      expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
      expect(await textOf(entryId)).toBe("theirs");
      expect(await allEntries()).toHaveLength(1);
    }
  });

  it("says so if the text is in place, but the version can't be removed", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const { choice } = await show(id);
    failOnce("bulkWrite", (name) => name === "setAside");
    expect(await putInPlace(choice)).toEqual({ isCleared: false });
    expect(await textOf(entryId)).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);

    // Then there is nothing to choose, and clearing it loses nothing.
    const again = await show(id);
    expect(again.version).toMatchObject({ isSameText: true, canUse: false });
    await discardVersion(again.choice);
    expect(await textOf(entryId)).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("isn't the same text if only the prompt differs", async () => {
    const id = await setAsideText(await tab.create("same"), "same", { prompt });
    expect((await show(id)).version).toMatchObject({
      isSameText: false,
      canUse: true,
    });
  });

  it("makes one new entry, also when two tabs do it", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const { choice } = await show(id);

    failOnce("bulkWrite", (name) => name === "setAside");
    expect(await saveAsNewEntry(choice)).toMatchObject({ isCleared: false });
    expect(await allEntries()).toHaveLength(2);

    await Promise.allSettled([saveAsNewEntry(choice), saveAsNewEntry(choice)]);
    expect(await allEntries()).toHaveLength(2);
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("makes another new entry if the first one was changed since", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const { choice } = await show(id);
    failOnce("bulkWrite", (name) => name === "setAside");
    await saveAsNewEntry(choice);
    const [copy] = (await allEntries()).filter((entry) => entry.id !== entryId);
    await tab.edit(copy.id, "changed");

    const { id: newId } = await saveAsNewEntry(choice);
    expect(newId).not.toBe(copy.id);
    expect(await textOf(newId)).toBe("mine");
    expect(await textOf(copy.id)).toBe("changed");
  });
});

describe("an entry that is open in an editor", () => {
  let text: string;
  function open(entryId: string) {
    text = "";
    return openEntry({
      id: entryId,
      readEditor: () => ({ plaintext: text, prompt: null }),
      showInEditor: (plaintext) => (text = plaintext),
      onStateChange: () => {},
      isComposing: () => false,
    });
  }

  it("has its typed text stored first, which is then shown", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const editor = open(entryId);
    await until(() => expect(text).toBe("theirs"));
    text = "just typed";
    editor.edited();
    expect((await show(id)).version.entry!.text).toBe("just typed");
    await editor.close();
  });

  it("keeps what is typed after the version was shown", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const editor = open(entryId);
    await until(() => expect(text).toBe("theirs"));
    const { choice } = await show(id);
    text = "just typed";
    editor.edited();
    await expect(putInPlace(choice)).rejects.toBeInstanceOf(
      ChangedMeanwhileError
    );
    expect(await textOf(entryId)).toBe("just typed");
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
    await editor.close();
  });

  it("can't be replaced while its text can't be stored", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine");
    const editor = open(entryId);
    await until(() => expect(text).toBe("theirs"));
    let isBroken = true;
    failStorage("bulkWrite", (name) => isBroken && name === "entries");
    text = "just typed";
    editor.edited();

    const { version, choice } = await show(id);
    expect(version).toMatchObject({
      canUse: false,
      entry: { isUnsaved: true },
    });
    await expect(putInPlace(choice)).rejects.toBeInstanceOf(
      ChangedMeanwhileError
    );
    isBroken = false;
    await editor.close();
    expect(await textOf(entryId)).toBe("just typed");
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
  });

  // This tab can't know of it. The editor's save comes after the choice.
  it("keeps what is typed in another tab on its screen, and both others", async () => {
    const entryId = await tab.create("theirs");
    const { contentId: baseContentId } = (await tab.find(entryId))!;
    const id = await setAsideText(entryId, "mine");
    await putInPlace((await show(id)).choice);
    await saveEntry({
      id: entryId,
      plaintext: "typed there",
      prompt: null,
      baseContentId,
    });
    expect(await textOf(entryId)).toBe("typed there");
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
  });
});

describe("a version that can't be read", () => {
  it("is listed without its text while its key isn't here", async () => {
    const entryId = await tab.create("theirs");
    const id = await setAsideText(entryId, "mine", { reason: "locked" });
    await makeCurrent(key);
    const { salt } = await newKey("earlier");
    const row = (await tab.db.setAside.findOne(id).exec())!;
    await row.incrementalModify((stored) => ({
      ...stored,
      entry: { ...stored.entry, salt },
    }));

    const { version, choice } = await show(id);
    expect(version).toMatchObject({
      text: null,
      problem: "locked",
      canUse: false,
    });
    await expect(putInPlace(choice)).rejects.toThrow();
    await expect(saveAsNewEntry(choice)).rejects.toThrow();
    expect(await setAsideTexts(tab.db).catch(() => "still there")).toBe(
      "still there"
    );
    await discardVersion(choice);
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("can only be discarded if its key is here", async () => {
    const entryId = await tab.create("theirs");
    const iv = Buffer.from(new Uint8Array(12)).toString("base64");
    const id = await setAsideText(entryId, "mine", { iv });
    const { version, choice } = await show(id);
    expect(version).toMatchObject({
      text: null,
      problem: "damaged",
      canUse: false,
    });
    await expect(saveAsNewEntry(choice)).rejects.toThrow();
    await discardVersion(choice);
    expect(await allEntries()).toHaveLength(1);
  });

  it("isn't put in place of a text that can't be read either", async () => {
    const iv = Buffer.from(new Uint8Array(12)).toString("base64");
    const entryId = await tab.create("theirs", { iv });
    const id = await setAsideText(entryId, "mine");
    const { version, choice } = await show(id);
    expect(version).toMatchObject({ text: "mine", canUse: false });
    await expect(putInPlace(choice)).rejects.toThrow();
    expect(await textOf((await saveAsNewEntry(choice)).id)).toBe("mine");
  });
});

it("stores nothing but ciphertext, with a key that stays", async () => {
  const item = `keyring:${key.salt}`;
  for (const choose of [putInPlace, saveAsNewEntry]) {
    const id = await setAsideText(await tab.create("theirs"), "a secret");
    const { choice } = await show(id);
    cryptoItems.delete(item);
    await choose(choice);
    expect(cryptoItems.has(item)).toBe(true);
  }
  expect(JSON.stringify(await allEntries())).not.toContain("secret");
});

describe("while syncing", () => {
  it("both choices reach the server after a real conflict", async () => {
    const ids = await onServer("one", "two");
    tab = await openSyncedTab();
    setReady({ userId: "me", db: tab.db });
    await tab.stop();
    for (const id of ids) {
      await tab.edit(id, "mine");
      await editElsewhere(id, "theirs");
    }
    tab.sync();
    await until(async () =>
      expect(await setAsideTexts(tab.db)).toEqual(["mine", "mine"])
    );
    await untilClean(tab.db);

    const rows = await tab.db.setAside.find().exec();
    const idOf = (entryId: string) =>
      rows.find((row) => row.entryId === entryId)!.id;
    await putInPlace((await show(idOf(ids[0]))).choice);
    const { id: newId } = await saveAsNewEntry(
      (await show(idOf(ids[1]))).choice
    );
    await untilClean(tab.db);
    expect(await textOnServer(ids[0])).toBe("mine");
    expect(await textOnServer(ids[1])).toBe("theirs");
    expect(await textOnServer(newId)).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("keeps the version if the entry is deleted elsewhere meanwhile", async () => {
    const [entryId] = await onServer("theirs");
    tab = await openSyncedTab();
    setReady({ userId: "me", db: tab.db });
    const id = await setAsideText(entryId, "mine");
    const { choice } = await show(id);
    deleteElsewhere(entryId);
    await until(async () => expect(await tab.find(entryId)).toBeUndefined());
    await expect(putInPlace(choice)).rejects.toBeInstanceOf(
      ChangedMeanwhileError
    );
    expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
    expect((await show(id)).version.entry).toBeNull();
  });
});

it("gives up only a text that the server doesn't have, and never a deletion", async () => {
  const id = await tab.create("mine");
  const entry = (await tab.db.entries.findOne(id).exec())!.toMutableJSON();
  await setAside(tab.db, entry, "locked");
  await markDiscarded(tab.db, `${id}:${entry.contentId}`);

  expect(await isGivenUp(tab.db, entry, null)).toBe(true);
  const base = { contentId: entry.contentId } as PushRow["base"];
  expect(await isGivenUp(tab.db, entry, base)).toBe(false);
  const deleted = { ...entry, status: "DELETED" as const, ciphertext: null };
  expect(await isGivenUp(tab.db, deleted, null)).toBe(false);
});
