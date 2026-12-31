import "fake-indexeddb/auto";
import { RxStorageInstanceDexie } from "rxdb/plugins/storage-dexie";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createObjectId } from "../../utils/objectId";
import { type LocalEntry } from "./database";
import {
  deleteEntryForever,
  EntryDeletedError,
  loadEntry,
  restoreEntry,
  saveEntry,
  trashEntry,
} from "./entries";
import { cryptoItems } from "./memoryStorage";
import { setNotReady, setReady, untilReady } from "./ready";
import {
  deleteElsewhere,
  editElsewhere,
  failOnce,
  key,
  makeCurrent,
  newKey,
  onServer,
  openSyncedTab,
  openTab,
  read,
  server,
  setAsideTexts,
  textOnServer,
  until,
  untilClean,
} from "./testSetup";

vi.mock("../localForage", () => import("./memoryStorage"));

type Tab = Awaited<ReturnType<typeof openTab>>;
let tab: Tab;

const save = (fields: Partial<Parameters<typeof saveEntry>[0]> = {}) =>
  saveEntry({
    id: createObjectId(),
    plaintext: "text",
    prompt: null,
    baseContentId: null,
    ...fields,
  });

const textOf = async (id: string) => read(await tab.find(id));
const allEntries = async () =>
  (await tab.db.entries.find().exec()).map((doc) => doc.toMutableJSON());

/** Uses the tab's database, as opening the account does. */
function use(opened: Tab) {
  tab = opened;
  setReady({ userId: "me", db: tab.db });
}

afterEach(setNotReady);

describe("on this device", () => {
  beforeEach(async () => use(await openTab()));

  // Another tab drops a key that no entry needs, and can't know about this one.
  it("keeps the key that it encrypts with", async () => {
    await makeCurrent(await newKey("new password"));
    await makeCurrent(key);
    const item = `keyring:${key.salt}`;
    for (const write of ["insert", "update"]) {
      cryptoItems.delete(item);
      await save({ id: "0".repeat(24), plaintext: write });
      expect(cryptoItems.has(item)).toBe(true);
    }
  });

  it("creates the entry with its final id, before any network call", async () => {
    const id = createObjectId();
    const prompt = { id: createObjectId(), text: "How was it?" };

    const { contentId } = await save({ id, prompt, plaintext: "mine" });

    expect(id).toMatch(/^[0-9a-f]{24}$/);
    expect(server.pushes).toEqual([]);
    expect(await tab.find(id)).toMatchObject({
      id,
      contentId,
      status: "ACTIVE",
      prompt,
      version: 0,
      trashedAt: null,
      dirty: true,
    });
    expect(await textOf(id)).toBe("mine");

    tab.sync();
    await untilClean(tab.db);
    expect([...server.entries.keys()]).toEqual([id]);
    expect(await textOnServer(id)).toBe("mine");
  });

  it("stores no plaintext", async () => {
    await save({ plaintext: "a secret" });
    expect(JSON.stringify(await allEntries())).not.toContain("secret");
  });

  it("sets the stored version aside when it isn't the one the editor started from", async () => {
    const id = await tab.create("original");
    const { contentId: baseContentId } = (await tab.find(id))!;
    await tab.edit(id, "from another tab");

    await save({ id, plaintext: "mine", baseContentId });

    expect(await textOf(id)).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual(["from another tab"]);
  });

  it("sets it aside before replacing it, and only once if the save is repeated", async () => {
    const id = await tab.create("original");
    const { contentId: baseContentId } = (await tab.find(id))!;
    await tab.edit(id, "theirs");
    const lost = failOnce("bulkWrite", (collection) => collection === "entries");

    const attempt = () => save({ id, plaintext: "mine", baseContentId });
    await expect(attempt()).rejects.toThrow();
    expect(lost.hasFailed()).toBe(true);
    expect(await textOf(id)).toBe("theirs");
    expect(await setAsideTexts(tab.db)).toEqual(["theirs"]);

    await attempt();
    expect(await textOf(id)).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual(["theirs"]);
  });

  it("gives new text a new contentId, and keeps it when the status changes", async () => {
    const id = createObjectId();
    const first = await save({ id });
    const second = await save({ id, baseContentId: first.contentId });
    expect(second.contentId).not.toBe(first.contentId);

    const changes: Partial<LocalEntry>[] = [];
    for (const change of [trashEntry, restoreEntry, trashEntry]) {
      await tab.db.entries
        .findOne(id)
        .exec()
        .then((doc) =>
          doc!.incrementalPatch({ dirty: false, updatedAt: "2020-01-01" })
        );
      await change(id);
      const entry = (await tab.find(id))!;
      expect(entry).toMatchObject({ ...second, dirty: true });
      expect(entry.updatedAt > "2020-01-01").toBe(true);
      changes.push({ status: entry.status, trashedAt: entry.trashedAt });
    }
    expect(changes).toEqual([
      { status: "TRASHED", trashedAt: expect.any(String) },
      { status: "ACTIVE", trashedAt: null },
      { status: "TRASHED", trashedAt: expect.any(String) },
    ]);
  });

  it("keeps an entry in the trash when its text is saved", async () => {
    const id = createObjectId();
    const { contentId: baseContentId } = await save({ id });
    await trashEntry(id);
    await save({ id, baseContentId, plaintext: "edited" });
    expect(await tab.find(id)).toMatchObject({ status: "TRASHED" });
    expect(await textOf(id)).toBe("edited");
  });

  it("refuses to delete an entry that isn't in the trash", async () => {
    const id = await tab.create("text");
    await expect(deleteEntryForever(id)).rejects.toThrow("isn't in the trash");
    expect(await tab.find(id)).toMatchObject({ status: "ACTIVE" });
    expect(await textOf(id)).toBe("text");
  });

  it("deleting clears ciphertext, iv and prompt on the device", async () => {
    const id = createObjectId();
    await save({ id, prompt: { id: createObjectId(), text: "Why?" } });
    await trashEntry(id);
    const { trashedAt } = (await tab.find(id))!;

    await deleteEntryForever(id);

    expect(await tab.find(id)).toMatchObject({
      status: "DELETED",
      ciphertext: null,
      iv: null,
      prompt: null,
      trashedAt,
      dirty: true,
    });
    expect(await loadEntry(id)).toBeNull();
    // Such as from another tab that still lists it.
    await expect(deleteEntryForever(id)).resolves.toBeUndefined();
  });

  it("doesn't bring a deleted entry back, but keeps what was typed", async () => {
    const id = createObjectId();
    const { contentId: baseContentId } = await save({ id });
    await trashEntry(id);
    await deleteEntryForever(id);

    const late = save({ id, plaintext: "typed late", baseContentId });

    await expect(late).rejects.toBeInstanceOf(EntryDeletedError);
    expect(await tab.find(id)).toMatchObject({ status: "DELETED" });
    expect(await setAsideTexts(tab.db)).toEqual(["typed late"]);
    await expect(restoreEntry(id)).rejects.toBeInstanceOf(EntryDeletedError);
  });

  it("saves what was typed before the account was open", async () => {
    setNotReady();
    const id = createObjectId();
    const saving = save({ id, plaintext: "typed early" });
    // The save has got as far as it can when this one is waiting too.
    const settled = vi.fn();
    const later = untilReady();
    later.then(settled);
    expect(await allEntries()).toEqual([]);
    expect(settled).not.toHaveBeenCalled();

    setReady({ userId: "me", db: tab.db });
    await saving;
    expect(await textOf(id)).toBe("typed early");
  });

  it("can leave a stored text in place that was typed later", async () => {
    const id = createObjectId();
    const { contentId: baseContentId } = await save({ id, plaintext: "base" });
    const newer = await save({ id, plaintext: "newer", baseContentId });
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    const late = {
      id,
      plaintext: "older",
      baseContentId,
      typedAt: minuteAgo,
      yieldsToNewer: () => true,
    };

    // The version that the save has is still the one it started from.
    expect(await save(late)).toEqual({ contentId: baseContentId });
    expect((await tab.find(id))!.contentId).toBe(newer.contentId);
    expect(await setAsideTexts(tab.db)).toEqual(["older"]);
  });

  it("compares when the texts were typed, and not when the entry changed", async () => {
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000).toISOString();
    const id = createObjectId();
    const { contentId: baseContentId } = await save({ id, plaintext: "base" });
    const older = { id, plaintext: "older", typedAt: minutesAgo(2) };
    await save({ ...older, baseContentId });
    await trashEntry(id);

    await save({
      id,
      plaintext: "newer",
      baseContentId,
      typedAt: minutesAgo(1),
      yieldsToNewer: () => true,
    });
    expect(await textOf(id)).toBe("newer");
    expect(await setAsideTexts(tab.db)).toEqual(["older"]);
  });

  it("replaces a newer text, setting it aside, unless it's told otherwise", async () => {
    const id = createObjectId();
    const { contentId: baseContentId } = await save({ id, plaintext: "base" });
    await save({ id, plaintext: "newer", baseContentId });
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    await save({ id, plaintext: "older", baseContentId, typedAt: minuteAgo });
    expect(await textOf(id)).toBe("older");
    expect(await setAsideTexts(tab.db)).toEqual(["newer"]);
  });

  it("doesn't save in another account than the one it's for", async () => {
    await expect(save({ userId: "someone else" })).rejects.toThrow(
      "Another account"
    );
    setNotReady();
    const waiting = save({ userId: "someone else" });
    setReady({ userId: "me", db: tab.db });
    await expect(waiting).rejects.toThrow("Another account");
    expect(await allEntries()).toEqual([]);
  });

  it("doesn't save in an account that is opened after this one is closed", async () => {
    setNotReady();
    const saving = save();
    setNotReady();
    await expect(saving).rejects.toThrow("isn't open");
  });
});

describe("while syncing", () => {
  let id: string;
  beforeEach(async () => {
    [id] = await onServer("original");
    use(await openSyncedTab());
  });

  it("keeps another device's text that is pulled between loading and saving", async () => {
    const opened = await loadEntry(id);
    expect(opened?.plaintext).toBe("original");
    await editElsewhere(id, "theirs");
    await until(async () => expect(await textOf(id)).toBe("theirs"));

    await save({ id, plaintext: "mine", baseContentId: opened!.contentId });

    expect(await textOf(id)).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual(["theirs"]);
    await untilClean(tab.db);
    expect(await textOnServer(id)).toBe("mine");
  });

  // The save has read the entry by then, so only the write itself can notice.
  it("keeps another device's text that is pulled during the save", async () => {
    const opened = await loadEntry(id);
    const { bulkWrite } = RxStorageInstanceDexie.prototype;
    let pulled = false;
    vi.spyOn(RxStorageInstanceDexie.prototype, "bulkWrite").mockImplementation(
      async function (this: RxStorageInstanceDexie<any>, rows, context) {
        if (context === "incremental-write" && !pulled) {
          pulled = true;
          await editElsewhere(id, "theirs");
          await until(async () => expect(await textOf(id)).toBe("theirs"));
        }
        return bulkWrite.call(this, rows, context);
      }
    );

    await save({ id, plaintext: "mine", baseContentId: opened!.contentId });

    expect(pulled).toBe(true);
    expect(await textOf(id)).toBe("mine");
    expect(await setAsideTexts(tab.db)).toEqual(["theirs"]);
  });

  it("keeps what was typed in an entry that another device deleted", async () => {
    const opened = await loadEntry(id);
    deleteElsewhere(id);
    await until(async () => expect(await tab.find(id)).toBeUndefined());

    const late = save({ id, baseContentId: opened!.contentId });

    await expect(late).rejects.toBeInstanceOf(EntryDeletedError);
    expect(await tab.find(id)).toBeUndefined();
    expect(await setAsideTexts(tab.db)).toEqual(["text"]);
  });
});
