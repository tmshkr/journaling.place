import { env } from "@repo/env";
import { test, expect, Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import {
  blockSync,
  makeSyncBlockable,
  unblockSync,
} from "../utils/blockSync";
import { changePassword } from "../utils/changePassword";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { navigate } from "../utils/navigate";
import { newDevice } from "../utils/newDevice";
import { newSignedOutContext } from "../utils/newSignedOutContext";
import { signIn } from "../utils/signIn";
import { typeInEditor } from "../utils/typeInEditor";
const { MONGO_URI } = env;

let mongoClient: MongoClient;
// Two devices of the same user, which most of the tests share.
let one: Page;
let other: Page;

test.describe.configure({ mode: "default" });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(60 * 1000);
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
  one = await newDevice(browser);
  other = await newDevice(browser);
});

test.afterAll(async () => {
  await one?.context().close();
  await other?.context().close();
  await mongoClient?.close();
});

test.beforeEach(async () => {
  test.setTimeout(60 * 1000);
  for (const page of [one, other]) {
    await page.setViewportSize({ width: 1280, height: 720 });
    // A new page, so that nothing is left in the editor or the dialog.
    await page.goto("/new");
    await expect(status(page, "succeeded")).toBeVisible();
    // The code of the pages can't be loaded offline.
    for (const path of ["/journal", "/trash", "/new"]) {
      await navigate(page, path);
      await page.waitForURL(`**${path}`);
    }
    await expect(editor(page)).toBeVisible();
  }
});

const status = (page: Page, name: string) =>
  page.locator(`[data-test="network-${name}"]`);
const editor = (page: Page) => page.locator('[data-test="editor"] .ql-editor');
const listed = (page: Page, text: string) =>
  page.locator('[data-test="JournalList-entry"]', { hasText: text });
const notice = (page: Page) => page.locator('[data-test="set-aside-notice"]');
const dialog = (page: Page) => page.locator('[data-test="ReviewVersions"]');
const version = (page: Page) => page.locator('[data-test="review-version"]');
const entryNow = (page: Page) => page.locator('[data-test="review-entry"]');
const button = (page: Page, name: string) =>
  dialog(page).getByRole("button", { name, exact: true });
const journals = () => mongoClient.db().collection("Journal");
const findJournal = (id: string) =>
  journals().findOne({ _id: new ObjectId(id) });

/** Writes an entry, waits until it's synced, and returns its id. */
async function writeEntry(page: Page, text: string) {
  await navigate(page, "/new");
  await page.waitForURL("**/new");
  await typeInEditor(page, text);
  await navigate(page, "/journal");
  const href = await listed(page, text).getAttribute("href");
  const id = href!.split("/").pop()!;
  await expect.poll(async () => !!(await findJournal(id))).toBe(true);
  return id;
}

async function openEntry(page: Page, id: string, text: string) {
  await expect(async () => {
    await navigate(page, `/journal/${id}`);
    await expect(editor(page)).toContainText(text, { timeout: 1000 });
  }).toPass();
}

/** Has both devices edit an entry offline. `one` syncs first, and wins. */
async function makeConflict(text = `entry ${Date.now()}`) {
  const id = await writeEntry(one, text);
  for (const page of [one, other]) await openEntry(page, id, text);
  for (const page of [one, other]) await page.context().setOffline(true);
  await typeInEditor(one, "THEIRS ");
  await typeInEditor(other, "MINE ");
  for (const page of [one, other]) {
    await expect(status(page, "saved")).toBeVisible();
  }
  await one.context().setOffline(false);
  await expect(status(one, "succeeded")).toBeVisible();
  await other.context().setOffline(false);
  await expect(notice(other)).toBeVisible({ timeout: 15_000 });
  await expect(editor(other)).toContainText("THEIRS");
  return id;
}

async function review(page: Page) {
  await notice(page).getByRole("button", { name: "Review" }).click();
  await expect(version(page)).toBeVisible();
}

test("two devices edit one entry offline: both texts can be read, and either can be kept", async () => {
  const id = await makeConflict();
  await expect(notice(other)).toContainText("1 entry has another version");
  // Only the device that has the other version tells of it, and it doesn't open
  // by itself.
  await expect(notice(one)).toHaveCount(0);
  await expect(dialog(other)).toHaveCount(0);

  await review(other);
  await expect(version(other)).toContainText("MINE");
  await expect(entryNow(other)).toContainText("THEIRS");
  await button(other, "Use this version").click();
  await expect(dialog(other)).toContainText("The entry has this version now.");
  await button(other, "Done").click();
  await expect(dialog(other)).toHaveCount(0);
  await expect(notice(other)).toHaveCount(0);
  // The editors that have the entry open show it, here and there.
  for (const page of [other, one]) {
    await expect(editor(page)).toContainText("MINE");
    await expect(editor(page)).not.toContainText("THEIRS");
  }
  await expect(notice(one)).toHaveCount(0);

  const text = `kept twice ${Date.now()}`;
  const second = await makeConflict(text);
  expect(second).not.toBe(id);
  // Choosing is local, so it works without a connection.
  await other.context().setOffline(true);
  await review(other);
  await button(other, "Save as a new entry").click();
  await expect(dialog(other)).toContainText("an entry of its own now");
  await dialog(other).getByRole("link", { name: "Open the new entry" }).click();
  await expect(dialog(other)).toHaveCount(0);
  await expect(editor(other)).toContainText("MINE");
  await expect(notice(other)).toHaveCount(0);
  await other.context().setOffline(false);

  await navigate(one, "/journal");
  await expect(listed(one, text)).toHaveCount(2);
  await expect(listed(one, "MINE").filter({ hasText: text })).toHaveCount(1);
  await expect(listed(one, "THEIRS").filter({ hasText: text })).toHaveCount(1);
});

test("discarding asks once more, which a double click or a held key doesn't answer", async () => {
  await makeConflict(`long ${Date.now()} ${"many words ".repeat(150)}`);
  await review(other);
  const discard = button(other, "Discard");
  const keep = button(other, "Keep it");
  const confirm = button(other, "Discard for good");

  for (const [width, height] of [
    [320, 568],
    [375, 812],
    [1280, 720],
  ]) {
    await other.setViewportSize({ width, height });
    for (const name of ["Use this version", "Save as a new entry", "Discard"]) {
      await expect(button(other, name)).toBeInViewport({ ratio: 1 });
    }
    const place = await discard.boundingBox();
    await discard.dblclick();
    await expect(keep).toBeFocused();
    expect(await keep.boundingBox()).toEqual(place);
    await expect(dialog(other)).toContainText("It can't be brought back");
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await keep.click();
    await expect(discard).toBeFocused();
  }

  // Playwright repeats a key that is pressed again before it's released.
  for (let i = 0; i < 5; i++) await other.keyboard.down("Enter");
  await other.keyboard.up("Enter");
  await expect(keep).toBeFocused();
  await other.keyboard.press("Escape");
  await expect(dialog(other)).toHaveCount(0);
  await expect(notice(other)).toBeVisible();

  await review(other);
  await discard.click();
  await confirm.click();
  await expect(dialog(other)).toContainText("The version was discarded.");
  await button(other, "Done").click();
  await expect(notice(other)).toHaveCount(0);
  await expect(editor(other)).toContainText("THEIRS");
});

test("several versions are gone through with the keyboard", async () => {
  await makeConflict(`first ${Date.now()}`);
  await navigate(other, "/new");
  await makeConflict(`second ${Date.now()}`);
  await expect(notice(other)).toContainText("2 entries have another version");
  await notice(other).getByRole("button", { name: "Review" }).focus();
  await other.keyboard.press("Enter");
  await expect(button(other, "Close")).toBeFocused();
  await expect(dialog(other)).toContainText("1 of 2");

  await button(other, "Next").focus();
  await other.keyboard.press("Enter");
  await expect(dialog(other)).toContainText("2 of 2");
  await expect(version(other)).toContainText("MINE");

  // The next version must not be used by the same key.
  await button(other, "Use this version").focus();
  for (let i = 0; i < 5; i++) await other.keyboard.down("Enter");
  await other.keyboard.up("Enter");
  await expect(dialog(other)).toContainText("The entry has this version now.");
  await expect(
    dialog(other).getByRole("heading", { name: "Another version" })
  ).toBeFocused();
  await button(other, "Next version").click();
  await expect(version(other)).toContainText("MINE");
  await button(other, "Use this version").dblclick();
  await expect(dialog(other)).toContainText("The entry has this version now.");
  await button(other, "Done").click();
  await expect(notice(other)).toHaveCount(0);
});

test("a choice isn't carried out if the entry changed since, or in another tab", async () => {
  await makeConflict();
  await review(other);
  const tab = await other.context().newPage();
  await tab.goto("/journal");
  await expect(notice(tab)).toBeVisible();

  await typeInEditor(one, "NEWER ");
  await expect(listed(tab, "NEWER")).toHaveCount(1);
  await button(other, "Use this version").click();
  await expect(dialog(other)).toContainText("so nothing was done");
  await expect(entryNow(other)).toContainText("NEWER");
  await expect(version(other)).toContainText("MINE");

  await review(tab);
  await button(tab, "Save as a new entry").click();
  await expect(dialog(tab)).toContainText("an entry of its own now");
  await tab.close();
  await button(other, "Save as a new entry").click();
  await expect(dialog(other)).toContainText("isn't here any more");
  await button(other, "Done").click();
  await navigate(other, "/journal");
  await expect(listed(other, "NEWER")).toHaveCount(1);
});

test("the line above the page never moves what is being typed, or takes the focus", async () => {
  const text = `typing ${Date.now()}`;
  const id = await writeEntry(one, text);
  // The conflict is about another entry than the one that is being written.
  for (const page of [one, other]) await openEntry(page, id, text);
  await other.context().setOffline(true);
  await typeInEditor(other, "MINE ");
  await expect(status(other, "saved")).toBeVisible();
  await typeInEditor(one, "THEIRS ");
  await expect
    .poll(async () => (await findJournal(id))!.version)
    .toBeGreaterThan(1);
  await navigate(other, "/new");
  await other.waitForURL("**/new");
  await editor(other).click();
  const top = async () => (await editor(other).boundingBox())!.y;
  const before = await top();
  const live = other.locator('[aria-live="polite"]', { has: notice(other) });
  const isSetAside = () =>
    other.evaluate(
      () =>
        new Promise<boolean>(async (resolve) => {
          for (const { name } of await indexedDB.databases()) {
            if (!name?.includes("--setAside")) continue;
            const db = await new Promise<IDBDatabase>((opened) => {
              const request = indexedDB.open(name);
              request.onsuccess = () => opened(request.result);
            });
            const names = [...db.objectStoreNames].filter((n) => n === "docs");
            for (const store of names) {
              const count = await new Promise<number>((counted) => {
                const request = db.transaction(store).objectStore(store).count();
                request.onsuccess = () => counted(request.result);
              });
              if (count) return db.close(), resolve(true);
            }
            db.close();
          }
          resolve(false);
        })
    );
  const wasSetAside = await isSetAside();
  expect(wasSetAside).toBe(false);

  await other.context().setOffline(false);
  let keysAfter = 0;
  for (let i = 0; keysAfter < 15 && i < 200; i++) {
    await other.keyboard.type("a");
    await other.waitForTimeout(100);
    if (await isSetAside()) keysAfter++;
    expect(await top()).toBe(before);
  }
  expect(keysAfter).toBe(15);
  await expect(notice(other)).toBeVisible();
  await expect(live).toHaveCount(1);
  await expect(editor(other)).toBeFocused();
  await expect(dialog(other)).toHaveCount(0);

  await review(other);
  await button(other, "Discard").click();
  await button(other, "Discard for good").click();
  await expect(dialog(other)).toContainText("The version was discarded.");
});

test("what was written in an entry that is deleted elsewhere can be a new entry", async () => {
  const text = `deleted ${Date.now()}`;
  const id = await writeEntry(one, text);
  await openEntry(other, id, text);
  await other.context().setOffline(true);
  await typeInEditor(other, "MINE ");
  await expect(status(other, "saved")).toBeVisible();

  await openEntry(one, id, text);
  await one.locator('[data-tooltip-html="Send to Trash"]').click();
  await navigate(one, "/trash");
  const row = one.getByRole("row").filter({ hasText: text });
  await row.getByRole("button", { name: "Permanently Delete" }).click();
  await one
    .locator('[data-test="DeleteEntryModal"]')
    .getByRole("button", { name: "Delete" })
    .click();
  await expect
    .poll(async () => (await findJournal(id))?.status)
    .toBe("DELETED");

  await other.context().setOffline(false);
  await expect(notice(other)).toBeVisible({ timeout: 15_000 });
  await review(other);
  await expect(dialog(other)).toContainText("permanently deleted elsewhere");
  await expect(entryNow(other)).toHaveCount(0);
  await expect(button(other, "Use this version")).toHaveCount(0);
  await button(other, "Save as a new entry").click();
  await button(other, "Done").click();
  await navigate(one, "/journal");
  await expect(listed(one, text)).toContainText("MINE");
});

test("a version with an earlier password can still be read after it was skipped", async ({
  browser,
}) => {
  test.setTimeout(90 * 1000);
  const context = await newSignedOutContext(browser);
  await makeSyncBlockable(context);
  const page = await context.newPage();
  try {
    await signIn(page, mongoClient);
    await enterJournalPassword(page, { saveSession: false });
    await expect(status(page, "succeeded")).toBeVisible();
    await blockSync(page);
    const text = `with the earlier password ${Date.now()}`;
    await navigate(page, "/new");
    await page.waitForURL("**/new");
    await typeInEditor(page, text);
    await navigate(page, "/journal");
    await expect(listed(page, text)).toHaveCount(1);
    await page.getByRole("link", { name: "Log Out" }).click();
    await page.getByRole("button", { name: "Log out anyway" }).click();
    await expect(page.locator('[data-test="sign-in-button"]')).toBeVisible({
      timeout: 15_000,
    });
    await unblockSync(page);

    await navigate(one, "/settings");
    await one.waitForURL("**/settings");
    await changePassword(one);

    await signIn(page, mongoClient);
    await enterJournalPassword(page, { saveSession: false });
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(notice(page)).toBeVisible({ timeout: 15_000 });
    await review(page);
    await expect(dialog(page)).toContainText("before your password was changed");
    await expect(dialog(page)).not.toContainText(text);
    await expect(button(page, "Save as a new entry")).toHaveCount(0);

    const password = dialog(page).getByLabel("Earlier password");
    await password.fill("not the password");
    await password.press("Enter");
    await expect(dialog(page)).toContainText("None of these versions");
    await password.fill("testpassword");
    await password.press("Enter");
    await expect(version(page)).toContainText(text);
    await button(page, "Save as a new entry").click();
    await button(page, "Done").click();
    await navigate(one, "/journal");
    await expect(listed(one, text)).toHaveCount(1);
  } finally {
    await context.close();
  }
});
