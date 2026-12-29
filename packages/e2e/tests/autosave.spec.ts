import { env } from "@repo/env";
import { test, expect, Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { typeInEditor } from "../utils/typeInEditor";
const { CF_SKIP_TOKEN, MONGO_URI } = env;

// Slows down the server's replies, so that a test can act during a save.
async function delayReplies(page: Page, delay: number) {
  await page.addInitScript((delay) => {
    const addEventListener = WebSocket.prototype.addEventListener;
    WebSocket.prototype.addEventListener = function (type, listener, options) {
      const isReply = type === "message" && typeof listener === "function";
      const delayed = (event) => setTimeout(() => listener(event), delay);
      addEventListener.call(this, type, isReply ? delayed : listener, options);
    };
  }, delay);
}

async function openEditor(page: Page) {
  await page.goto("/new");
  await enterJournalPassword(page);
  await page.waitForSelector('[data-test="network-succeeded"]');
}

// Reloads the page, so the entries come from the server.
async function expectOneSavedEntry(page: Page, id: string, text: string) {
  await page.goto("/journal");
  const entries = page.locator('[data-test="JournalList-entry"]');
  await expect(entries.filter({ hasText: id })).toHaveCount(1);
  await expect(entries.filter({ hasText: id })).toContainText(text);
}

async function createEntry(page: Page, text: string) {
  await page.goto("/new");
  await page.waitForSelector('[data-test="network-succeeded"]');
  await typeInEditor(page, text);
  await page.waitForTimeout(2000);

  await page.goto("/journal");
  const entry = page.locator('[data-test="JournalList-entry"]', {
    hasText: text,
  });
  return (await entry.getAttribute("href")) as string;
}

async function openEntry(page: Page, path: string, text: string) {
  await page.goto(path);
  await expect(page.locator(".ql-editor")).toContainText(text);
}

test.beforeEach(async ({ page }) => {
  await page.route("**", (route) => {
    route.continue({
      headers: {
        ...route.request().headers(),
        "x-cf-skip-token": CF_SKIP_TOKEN,
      },
    });
  });
});

test("an edit made during a save is saved", async ({ page }) => {
  await delayReplies(page, 500);
  await openEditor(page);
  const id = `during-save-${Date.now()}`;

  await typeInEditor(page, `${id} first`);
  await page.waitForSelector('[data-test="network-pending"]');
  await page.keyboard.type(" second");
  await page.waitForTimeout(3000);

  await expectOneSavedEntry(page, id, `${id} first second`);
});

test("a slow first save doesn't create a second entry", async ({ page }) => {
  test.setTimeout(30 * 1000);
  await delayReplies(page, 2000);
  await openEditor(page);
  const id = `slow-save-${Date.now()}`;

  await typeInEditor(page, `${id} first`);
  await page.waitForSelector('[data-test="network-pending"]');
  await page.keyboard.type(" second");
  await page.waitForTimeout(5000);

  await expectOneSavedEntry(page, id, `${id} first second`);
});

test("an edit made just before leaving the entry is saved", async ({
  page,
}) => {
  await openEditor(page);
  const id = `before-leaving-${Date.now()}`;

  await typeInEditor(page, id);
  await page.locator('a[href="/journal"]').first().click();
  await page.waitForURL("**/journal");

  // Without a reload, the list has to pick up the late save by itself.
  await expect(
    page.locator('[data-test="JournalList-entry"]').filter({ hasText: id }),
  ).toHaveCount(1);
  await expectOneSavedEntry(page, id, id);
});

test("a late save goes to the entry it was made in", async ({ page }) => {
  test.setTimeout(30 * 1000);
  const id = `${Date.now()}`;
  await openEditor(page);
  const paths: string[] = [];
  for (const name of ["one", "two"]) {
    paths.push(await createEntry(page, `${name}-${id}`));
  }

  await openEntry(page, paths[0], `one-${id}`);
  await typeInEditor(page, "edited ");
  // Within the app, so the editor stays and switches to the other entry.
  await page.evaluate(
    (path) => (window as any).next.router.push(path),
    paths[1],
  );
  await expect(page.locator(".ql-editor")).toContainText(`two-${id}`);
  await page.waitForTimeout(2000);

  await expectOneSavedEntry(page, `one-${id}`, "edited");
  await expectOneSavedEntry(page, `two-${id}`, `two-${id}`);
  await expect(
    page.locator('[data-test="JournalList-entry"]', { hasText: `two-${id}` }),
  ).not.toContainText("edited");
});

test("what is typed while the browser can't open the database is saved once it can", async ({
  page,
}) => {
  // The app waits longer after each time that it fails.
  test.setTimeout(60 * 1000);
  await openEditor(page);
  await page.addInitScript(() => {
    const { open } = IDBFactory.prototype;
    IDBFactory.prototype.open = function (name, version) {
      if (name.startsWith("rxdb-") && !window["test-can-open"]) {
        throw new DOMException("Broken", "UnknownError");
      }
      return open.call(this, name, version);
    };
  });
  await page.goto("/new");
  await page.waitForSelector('[data-test="network-error"]');
  const id = `opened late ${Date.now()}`;
  await typeInEditor(page, id);
  await expect(page.getByText("aren't saved yet")).toBeVisible();

  // Without a reload, which would lose the text.
  await page.evaluate(() => (window["test-can-open"] = true));
  await page.waitForSelector('[data-test="network-succeeded"]', {
    timeout: 40_000,
  });
  await expect(page.getByText("aren't saved yet")).toBeHidden();
  await page.evaluate(() => window["next"].router.push("/journal"));
  await expect(
    page.locator('[data-test="JournalList-entry"]', { hasText: id })
  ).toHaveCount(1);
});

test("an entry is only deleted from the trash, along with its last edit", async ({
  page,
}) => {
  test.setTimeout(30 * 1000);
  const text = `deleted-${Date.now()}`;
  await openEditor(page);
  const path = await createEntry(page, text);

  await openEntry(page, path, text);
  await page.locator('[data-tooltip-html="Send to Trash"]').click();
  await page.locator('[data-tooltip-html="Remove from Trash"]').waitFor();
  await expect(
    page.getByRole("button", { name: "Permanently Delete" }),
  ).toHaveCount(0);
  await typeInEditor(page, "edited ");

  await page.locator('a[href="/trash"]').first().click();
  await page.waitForURL("**/trash");
  const row = page.getByRole("row").filter({ hasText: text });
  const dialog = page.locator('[data-test="DeleteEntryModal"]');
  const openDialog = () =>
    row.getByRole("button", { name: "Permanently Delete" }).click();

  await openDialog();
  await expect(dialog).toContainText(text);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(1);

  await openDialog();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await page.waitForTimeout(2000);

  const mongoClient = await new MongoClient(MONGO_URI).connect();
  const entry = await mongoClient
    .db()
    .collection("Journal")
    .findOne({ _id: new ObjectId(path.split("/").pop()) });
  await mongoClient.close();
  expect(entry?.status).toBe("DELETED");
  // Absent, or null as older code leaves them.
  expect(entry?.ciphertext ?? null).toBeNull();
  expect(entry?.iv ?? null).toBeNull();
});
