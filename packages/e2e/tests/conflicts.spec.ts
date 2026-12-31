import { env } from "@repo/env";
import { test, expect, Browser, Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import { blockSync, makeSyncBlockable, unblockSync } from "../utils/blockSync";
import { changePassword } from "../utils/changePassword";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { navigate } from "../utils/navigate";
import { newDevice } from "../utils/newDevice";
import { newSignedOutContext } from "../utils/newSignedOutContext";
import { setText } from "../utils/setText";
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
const sessions = () => mongoClient.db().collection("Session");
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

/** Has two devices edit an entry offline. `one` syncs first, and wins. */
async function makeConflict(text = `entry ${Date.now()}`, loser = other) {
  const id = await writeEntry(one, text);
  for (const page of [one, loser]) await openEntry(page, id, text);
  for (const page of [one, loser]) await page.context().setOffline(true);
  await typeInEditor(one, "THEIRS ");
  await typeInEditor(loser, "MINE ");
  for (const page of [one, loser]) {
    await expect(status(page, "saved")).toBeVisible();
  }
  await one.context().setOffline(false);
  await expect(status(one, "succeeded")).toBeVisible();
  await loser.context().setOffline(false);
  await expect(notice(loser)).toBeVisible({ timeout: 15_000 });
  await expect(editor(loser)).toContainText("THEIRS");
  return id;
}

async function review(page: Page) {
  await notice(page).getByRole("button", { name: "Review" }).click();
  await expect(version(page)).toBeVisible();
}

/** Puts the version that is shown in place of the entry's text. */
async function replaceText(page: Page) {
  await button(page, "Use this version").click();
  await button(page, "Replace the text").click();
  await expect(dialog(page)).toContainText("The entry has this version now.");
}

/** Discards the version that is shown. */
async function discardVersion(page: Page) {
  await button(page, "Discard").click();
  await button(page, "Discard for good").click();
  await expect(dialog(page)).toContainText("The version was discarded.");
}

/** A new device that signs in, so that its session can end. */
async function openOwnDevice(browser: Browser) {
  const context = await newSignedOutContext(browser);
  await makeSyncBlockable(context);
  const page = await context.newPage();
  await signIn(page, mongoClient);
  await enterJournalPassword(page, { saveSession: false });
  await expect(status(page, "succeeded")).toBeVisible();
  return page;
}

/**
 * Logs a device out while it has something that isn't synced, and signs it in
 * again after the password was changed elsewhere, which it then asks about.
 */
async function changePasswordMeanwhile(page: Page) {
  await page.getByRole("link", { name: "Log Out" }).click();
  await page.getByRole("button", { name: "Log out anyway" }).click();
  await expect(page.locator('[data-test="sign-in-button"]')).toBeVisible({
    timeout: 15_000,
  });
  await unblockSync(page);

  await navigate(one, "/settings");
  await one.waitForURL("**/settings");
  await changePassword(one);
  await enterJournalPassword(other, { saveSession: false });

  await signIn(page, mongoClient);
  await enterJournalPassword(page, { saveSession: false });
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
  await replaceText(other);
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
    await discard.scrollIntoViewIfNeeded();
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

  await button(other, "Use this version").focus();
  for (let i = 0; i < 5; i++) await other.keyboard.down("Enter");
  await other.keyboard.up("Enter");
  await expect(button(other, "Keep the text")).toBeFocused();
  await expect(entryNow(other)).toContainText("THEIRS");
  // The next version must not be used by the same key.
  await button(other, "Replace the text").focus();
  for (let i = 0; i < 5; i++) await other.keyboard.down("Enter");
  await other.keyboard.up("Enter");
  await expect(dialog(other)).toContainText("The entry has this version now.");
  await expect(
    dialog(other).getByRole("heading", { name: "Another version" })
  ).toBeFocused();
  await button(other, "Next version").click();
  await expect(version(other)).toContainText("MINE");
  await button(other, "Use this version").dblclick();
  await expect(button(other, "Keep the text")).toBeFocused();
  await button(other, "Replace the text").click();
  await expect(dialog(other)).toContainText("The entry has this version now.");
  await button(other, "Done").click();
  await expect(notice(other)).toHaveCount(0);
});

test("both texts are in view on a small phone, before anything can be chosen", async () => {
  await makeConflict(`long ${Date.now()} ${"many words ".repeat(150)}`);
  for (const [width, height] of [
    [320, 568],
    [375, 667],
  ]) {
    await other.setViewportSize({ width, height });
    await review(other);
    for (const name of ["The other version", "The entry now"]) {
      await expect(dialog(other).getByRole("heading", { name })).toBeInViewport(
        { ratio: 1 }
      );
    }
    // Two lines of text are 64 pixels high.
    for (const panel of [version(other), entryNow(other)]) {
      const { height: panelHeight } = (await panel.boundingBox())!;
      await expect(panel).toBeInViewport({ ratio: (64 + 13) / panelHeight });
    }
    const use = button(other, "Use this version");
    await expect(use).not.toBeInViewport();
    const more = dialog(other).getByText("Scroll down to choose");
    await expect(more).toBeVisible();

    await use.scrollIntoViewIfNeeded();
    const place = await use.boundingBox();
    await use.dblclick();
    const keep = button(other, "Keep the text");
    await expect(keep).toBeFocused();
    expect(await keep.boundingBox()).toEqual(place);
    await expect(dialog(other)).toContainText("can't be brought back");
    await expect(button(other, "Replace the text")).toBeInViewport();
    await keep.click();
    await expect(use).toBeFocused();
    await expect(entryNow(other)).toContainText("THEIRS");
    await button(other, "Discard").scrollIntoViewIfNeeded();
    await expect(more).toBeHidden();
    await other.keyboard.press("Escape");
    await expect(dialog(other)).toHaveCount(0);
  }
  // Or the next test would be shown this one's.
  await review(other);
  await discardVersion(other);
});

test("both texts stay in view on a phone among several versions, also after a change or sideways", async () => {
  /** Two lines of each text, which are 64 pixels high, and the hint. */
  async function expectTextsInView() {
    for (const text of ["wide", "usual"] as const) {
      await setText(other, text);
      for (const panel of [version(other), entryNow(other)]) {
        const { height } = (await panel.boundingBox())!;
        await expect(panel).toBeInViewport({ ratio: (64 + 13) / height });
      }
      await expect(
        dialog(other).getByText("Scroll down to choose")
      ).toBeInViewport({ ratio: 1 });
    }
  }

  const words = "many words ".repeat(150);
  await makeConflict(`long ${Date.now()} ${words}`);
  await navigate(other, "/new");
  await makeConflict(`long too ${Date.now()} ${words}`);
  for (const [width, height] of [
    [320, 568],
    [568, 320],
    [667, 375],
  ]) {
    await other.setViewportSize({ width, height });
    await review(other);
    // The one that is open in both editors.
    await button(other, "Next").click();
    await expect(dialog(other)).toContainText("2 of 2");
    await expect(version(other)).toBeVisible();
    await expectTextsInView();

    const edited = `NEWER at ${width}`;
    await button(other, "Use this version").click();
    await typeInEditor(one, ` ${edited} `);
    await expect(editor(other)).toContainText(edited);
    await button(other, "Replace the text").click();
    await expect(dialog(other)).toContainText("so nothing was done");
    await expect(entryNow(other)).toContainText(edited);
    await expectTextsInView();
    await other.keyboard.press("Escape");
    await expect(dialog(other)).toHaveCount(0);
  }
  // Or the next test would be shown this one's.
  await other.setViewportSize({ width: 1280, height: 720 });
  await review(other);
  await discardVersion(other);
  await button(other, "Next version").click();
  await expect(version(other)).toBeVisible();
  await discardVersion(other);
});

test("a choice that fails can be made again with the keyboard", async () => {
  await makeConflict();
  await review(other);
  await other.evaluate(() => {
    const { prototype } = IDBObjectStore;
    const { add, put } = prototype;
    const fail = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    Object.assign(prototype, { add: fail, put: fail });
    Object.assign(window, {
      freeSpace: () => Object.assign(prototype, { add, put }),
    });
  });
  const save = button(other, "Save as a new entry");
  await save.focus();
  await other.keyboard.press("Enter");
  await expect(dialog(other)).toContainText("That didn't work");
  await expect(save).toBeFocused();
  await other.evaluate(() => (window as any).freeSpace());
  await other.keyboard.press("Enter");
  await expect(dialog(other)).toContainText("an entry of its own now");
});

test("the dialog's code is there before it's needed, but not on the sign-in page", async ({
  browser,
}) => {
  const tab = await other.context().newPage();
  const hasLoadedCode = (page: Page) =>
    page.evaluate(async () => {
      const scripts = performance
        .getEntriesByType("resource")
        .map(({ name }) => name)
        .filter((name) => name.includes("/_next/static/chunks/"));
      const texts = await Promise.all(
        scripts.map(async (name) => (await fetch(name)).text())
      );
      return texts.some((text) => text.includes("entry-in-dialog"));
    });
  // This page has no editor, which would load some of the same code.
  await tab.goto("/settings");
  await expect(status(tab, "succeeded")).toBeVisible();
  await expect.poll(() => hasLoadedCode(tab)).toBe(true);
  await tab.route("**/_next/static/chunks/**", (route) => route.abort());
  await makeConflict();
  await review(tab);
  await expect(version(tab)).toContainText("MINE");
  // Or the next test would be shown this one.
  await discardVersion(tab);
  await tab.close();

  const context = await newSignedOutContext(browser);
  const signedOut = await context.newPage();
  await signedOut.goto("/signin");
  await expect(signedOut.getByLabel("Email")).toBeVisible();
  await signedOut.waitForLoadState("networkidle");
  expect(await hasLoadedCode(signedOut)).toBe(false);
  await context.close();
});

test("versions can be reviewed after the session has expired", async ({
  browser,
}) => {
  test.setTimeout(90 * 1000);
  const page = await openOwnDevice(browser);
  const text = `expired ${Date.now()}`;
  const id = await makeConflict(text, page);
  const cookies = await page.context().cookies();
  const cookie = cookies.find(({ name }) => name.endsWith("session_token"))!;
  const [token] = decodeURIComponent(cookie.value).split(".");
  await sessions().deleteMany({ token });
  // The connection keeps the session that it was opened with.
  await blockSync(page);
  await unblockSync(page);
  await expect(page.locator('[data-test="session-expired"]')).toBeVisible({
    timeout: 15_000,
  });

  await review(page);
  await expect(version(page)).toContainText("MINE");
  await expect(entryNow(page)).toContainText("THEIRS");
  await replaceText(page);
  await button(page, "Done").click();
  await expect(editor(page)).toContainText("MINE");

  const contentId = (await findJournal(id))!.contentId;
  await signIn(page, mongoClient);
  await expect
    .poll(async () => (await findJournal(id))!.contentId, { timeout: 15_000 })
    .not.toBe(contentId);
  await expect(page.locator("#password")).toHaveCount(0);
  await openEntry(one, id, "MINE");
  await page.context().close();
});

test("discarding an edit with an earlier password brings back the entry as it synced", async ({
  browser,
}) => {
  test.setTimeout(90 * 1000);
  const page = await openOwnDevice(browser);
  const text = `synced ${Date.now()}`;
  const id = await writeEntry(page, text);
  await openEntry(page, id, text);
  await blockSync(page);
  await typeInEditor(page, "MINE ");
  await expect(status(page, "saved")).toBeVisible();
  await changePasswordMeanwhile(page);

  // It hasn't been given to the server when it's discarded.
  const skip = page.getByRole("button", { name: "Skip for now" });
  await expect(skip).toBeVisible();
  await blockSync(page);
  await skip.click();
  await review(page);
  await discardVersion(page);
  await button(page, "Done").click();
  await expect(notice(page)).toHaveCount(0);

  await unblockSync(page);
  await navigate(page, "/journal");
  await expect(listed(page, text)).toHaveCount(1, { timeout: 15_000 });
  await expect(listed(page, text)).not.toContainText("MINE");
  await expect(status(page, "succeeded")).toBeVisible();
  await expect(skip).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await openEntry(one, id, text);
  await expect(editor(one)).not.toContainText("MINE");
  await page.context().close();
});

test("a choice isn't carried out if the entry changed since, or in another tab", async () => {
  const text = `entry ${Date.now()}`;
  await makeConflict(text);
  await review(other);
  const tab = await other.context().newPage();
  await tab.goto("/journal");
  await expect(notice(tab)).toBeVisible();

  // It changes while the user is asked.
  await button(other, "Use this version").click();
  await typeInEditor(one, "NEWER ");
  await expect(listed(tab, text)).toContainText("NEWER");
  await button(other, "Replace the text").click();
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
  await expect(listed(other, text).filter({ hasText: "NEWER" })).toHaveCount(1);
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
                const request = db
                  .transaction(store)
                  .objectStore(store)
                  .count();
                request.onsuccess = () => counted(request.result);
              });
              if (count) return (db.close(), resolve(true));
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
  const page = await openOwnDevice(browser);
  try {
    await blockSync(page);
    const text = `with the earlier password ${Date.now()}`;
    await navigate(page, "/new");
    await page.waitForURL("**/new");
    await typeInEditor(page, text);
    await navigate(page, "/journal");
    await expect(listed(page, text)).toHaveCount(1);
    await changePasswordMeanwhile(page);
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(notice(page)).toBeVisible({ timeout: 15_000 });
    await review(page);
    await expect(dialog(page)).toContainText(
      "before your password was changed"
    );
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
    await page.context().close();
  }
});
