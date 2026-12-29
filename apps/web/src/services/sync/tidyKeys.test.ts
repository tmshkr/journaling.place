import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as keyring from "../keyring";
import { openDatabase } from "./database";
import { cryptoItems } from "./memoryStorage";
import { setAside } from "./setAside";
import {
  type Key,
  key,
  makeCurrent,
  newId,
  newKey,
  openTab,
  setAsideTexts,
  userId,
  writtenElsewhere,
} from "./testSetup";
import { tidyKeys } from "./tidyKeys";

vi.mock("../localForage", () => import("./memoryStorage"));

let tab: Awaited<ReturnType<typeof openTab>>;
let next: Key;

const isStored = ({ salt }: Key) => cryptoItems.has(`keyring:${salt}`);
const tidy = () => tidyKeys({ userId, db: tab.db });
/** Sets aside a version that was written with the current `key`. */
const setAsideText = async (text: string) =>
  setAside(tab.db, { ...(await writtenElsewhere(text)), dirty: true }, "edited");

beforeEach(async () => {
  tab = await openTab();
  next = await newKey("new password");
});
afterEach(() => vi.unstubAllGlobals());

describe("versions that were set aside", () => {
  it("are encrypted with the current key, whichever earlier one they had", async () => {
    const first = await newKey("first password");
    await setAsideText("with the old key");
    await makeCurrent(first);
    const encrypted = await keyring.encryptEntry("with the first key");
    const entry = { ...(await writtenElsewhere("")), ...encrypted, dirty: true };
    await setAside(tab.db, entry, "deleted");
    await makeCurrent(next);

    await tidy();

    keyring.forgetKeys();
    await keyring.adoptKeyFor(next.salt);
    expect((await setAsideTexts(tab.db)).sort()).toEqual([
      "with the first key",
      "with the old key",
    ]);
    const rows = await tab.db.setAside.find().exec();
    expect(rows.map(({ entry }) => entry.contentId)).toContain(entry.contentId);
    expect([isStored(first), isStored(key), isStored(next)]).toEqual([
      false,
      false,
      true,
    ]);
  });

  it("stay as they are if they can't be decrypted, with their key", async () => {
    const broken = await writtenElsewhere("broken");
    const iv = Buffer.alloc(12).toString("base64");
    await setAside(tab.db, { ...broken, iv, dirty: true }, "edited");
    await setAsideText("fine");
    await makeCurrent(next);

    await tidy();

    const salts = (await tab.db.setAside.find().exec()).map(
      ({ entry }) => entry.salt
    );
    expect(salts.sort()).toEqual([key.salt, next.salt].sort());
    expect(isStored(key)).toBe(true);
  });
});

describe("the old key", () => {
  it("is dropped only once no entry uses it", async () => {
    const id = await tab.create("not synced yet");
    await makeCurrent(next);
    await tidy();
    expect(isStored(key)).toBe(true);

    await tab.edit(id, "with the new key");
    await tidy();
    expect(isStored(key)).toBe(false);
  });

  it("is dropped though a password change is stored whose key is gone", async () => {
    const old = key;
    const change = { userId, from: next.salt, salt: "gone" };
    await keyring.saveChange(change);
    await makeCurrent(next);
    await tidy();
    expect(isStored(old)).toBe(false);
    expect(isStored(next)).toBe(true);
    expect(await keyring.listChanges(userId)).toEqual([change]);
  });

  it("is kept for the entries of another account on this device", async () => {
    const other = await openDatabase(newId());
    const entry = { ...(await writtenElsewhere("theirs")), dirty: true };
    await other.entries.insert(entry);
    await other.close();
    await makeCurrent(next);

    await tidy();
    expect(isStored(key)).toBe(true);

    const again = await openDatabase(other.name.replace("journal-", ""));
    await setAside(again, entry, "edited");
    await (await again.entries.findOne(entry.id).exec())!.remove();
    await again.close();
    await tidy();
    expect(isStored(key)).toBe(true);

    await (await openDatabase(other.name.replace("journal-", ""))).remove();
    await tidy();
    expect(isStored(key)).toBe(false);
  });

  // It takes the refused version's place if it wins the conflict.
  it("is kept for the server's version of a refused entry", async () => {
    const theirs = await writtenElsewhere("theirs");
    await tab.db.refused.insert({
      id: theirs.id,
      reason: "TOO_LARGE",
      base: null,
      server: theirs,
    });
    await makeCurrent(next);
    await tidy();
    expect(isStored(key)).toBe(true);
  });

  it("is kept if the browser can't tell which accounts there are", async () => {
    await makeCurrent(next);
    vi.spyOn(indexedDB, "databases").mockRejectedValue(new Error("no"));
    await expect(tidy()).rejects.toThrow();
    expect(isStored(key)).toBe(true);
  });

  it("is put back if another tab saves an entry with it meanwhile", async () => {
    await makeCurrent(next);
    const { dropUnusedKeys } = keyring;
    vi.spyOn(keyring, "dropUnusedKeys").mockImplementation(async (salts) => {
      await tab.create("from another tab");
      return dropUnusedKeys(salts);
    });
    await tidy();
    expect(isStored(key)).toBe(true);
  });
});
