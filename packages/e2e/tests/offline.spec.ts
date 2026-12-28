import { env } from "@repo/env";
import { test, expect, Browser, Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { typeInEditor } from "../utils/typeInEditor";
const { CF_SKIP_TOKEN, MONGO_URI } = env;

let mongoClient: MongoClient;
// Two devices of the same user, which all the tests share.
let one: Page;
let other: Page;

test.describe.configure({ mode: "serial" });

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
  test.setTimeout(30 * 1000);
  // A new page, so that nothing is left in the editor.
  for (const page of [one, other]) await loadPages(page);
});

const status = (page: Page, name: string) =>
  page.locator(`[data-test="network-${name}"]`);
const editor = (page: Page) => page.locator(".ql-editor");
const listed = (page: Page, text: string) =>
  page.locator('[data-test="JournalList-entry"]', { hasText: text });
const findJournal = (id: string) =>
  mongoClient
    .db()
    .collection("Journal")
    .findOne({ _id: new ObjectId(id) });

/** Goes to a page within the app, as a click on a link does. */
const navigate = (page: Page, path: string) =>
  page.evaluate((path) => (window as any).next.router.push(path), path);

/**
 * A device with nothing stored on it yet. It uses the saved session instead of
 * signing in, because only a few sign-in links a minute are sent.
 */
async function newDevice(browser: Browser) {
  const context = await browser.newContext({
    storageState: "storageState.json",
    baseURL: test.info().project.use.baseURL,
  });
  await context.route("**", (route) => {
    route.continue({
      headers: {
        ...route.request().headers(),
        "x-cf-skip-token": CF_SKIP_TOKEN,
      },
    });
  });
  const page = await context.newPage();
  await page.goto("/");
  await enterJournalPassword(page);
  return page;
}

/** Loads the pages that the tests use, as their code can't be loaded offline. */
async function loadPages(page: Page) {
  await page.goto("/new");
  await expect(status(page, "succeeded")).toBeVisible();
  for (const path of ["/journal", "/trash", "/new"]) {
    await navigate(page, path);
    await page.waitForURL(`**${path}`);
  }
  await expect(editor(page)).toBeVisible();
}

/** Writes an entry, waits until it's synced, and returns its id. */
async function writeEntry(page: Page, text: string) {
  await typeInEditor(page, text);
  await navigate(page, "/journal");
  const href = await listed(page, text).getAttribute("href");
  const id = href!.split("/").pop()!;
  await expect.poll(async () => !!(await findJournal(id))).toBe(true);
  return id;
}

test("an entry written offline survives navigation and closing the tab, and syncs once", async () => {
  const context = one.context();
  const text = `written offline ${Date.now()}`;

  await context.setOffline(true);
  await typeInEditor(one, text);
  await expect(status(one, "saved")).toBeVisible();
  await expect(one.locator('[data-test="network-status"]')).toHaveText(
    "Saved on this device"
  );

  await navigate(one, "/journal");
  await expect(listed(one, text)).toHaveCount(1);
  const id = (await listed(one, text).getAttribute("href"))!
    .split("/")
    .pop()!;
  await one.close();
  expect(await findJournal(id)).toBeNull();

  await context.setOffline(false);
  one = await context.newPage();
  await one.goto("/journal");
  await expect(listed(one, text)).toHaveCount(1);
  await expect(status(one, "succeeded")).toBeVisible();
  expect(await findJournal(id)).not.toBeNull();

  // It came from the server, once.
  await navigate(other, "/journal");
  await expect(listed(other, text)).toHaveCount(1);
});

test("trash, restore and delete work offline", async () => {
  const context = one.context();
  const text = `trashed offline ${Date.now()}`;
  const id = await writeEntry(one, text);
  await navigate(one, `/journal/${id}`);
  await expect(editor(one)).toContainText(text);
  const send = one.locator('[data-tooltip-html="Send to Trash"]');
  const restore = one.locator('[data-tooltip-html="Remove from Trash"]');

  await context.setOffline(true);
  await send.click();
  await restore.click();
  await send.click();
  await expect(restore).toBeVisible();
  await expect(status(one, "saved")).toBeVisible();

  await navigate(one, "/trash");
  const row = one.getByRole("row").filter({ hasText: text });
  await row.getByRole("button", { name: "Permanently Delete" }).click();
  const dialog = one.locator('[data-test="DeleteEntryModal"]');
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect((await findJournal(id))?.status).toBe("ACTIVE");

  await context.setOffline(false);
  await expect.poll(async () => (await findJournal(id))?.status).toBe("DELETED");
  expect((await findJournal(id))?.ciphertext ?? null).toBeNull();
  await expect(status(one, "succeeded")).toBeVisible();
});

test("a change on one device appears on the other without a reload", async () => {
  await navigate(other, "/journal");
  const text = `from the other device ${Date.now()}`;

  const id = await writeEntry(one, text);
  await expect(listed(other, text)).toHaveCount(1);

  await navigate(one, `/journal/${id}`);
  await expect(editor(one)).toContainText(text);
  await typeInEditor(one, "edited ");
  await expect(listed(other, text)).toContainText("edited");
});

test("an open, untouched entry shows another device's edit before the user types", async () => {
  const text = `open on both ${Date.now()}`;
  const id = await writeEntry(one, text);
  for (const page of [one, other]) {
    await expect(async () => {
      await navigate(page, `/journal/${id}`);
      await expect(editor(page)).toContainText(text, { timeout: 1000 });
    }).toPass();
  }

  // The other device's cursor is at the end, after the text that changes. The
  // arrow keys, because Home and End differ between systems.
  const pressForEach = async (page: Page, key: string) => {
    await editor(page).click();
    for (const _ of text) await page.keyboard.press(key);
  };
  await pressForEach(other, "ArrowRight");
  await pressForEach(one, "ArrowLeft");
  await one.keyboard.type("Edited, ");
  await expect(editor(other)).toContainText(`Edited, ${text}`);

  await other.keyboard.type(" and here");
  await expect(editor(one)).toContainText(`Edited, ${text} and here`);
});
