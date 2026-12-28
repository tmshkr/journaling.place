import { env } from "@repo/env";
import { test, expect, Page } from "@playwright/test";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { typeInEditor } from "../utils/typeInEditor";
const { CF_SKIP_TOKEN } = env;

const listed = (page: Page, text: string) =>
  page.locator('[data-test="JournalList-entry"]', { hasText: text });
/** Goes to a page within the app, as a click on a link does. */
const navigate = (page: Page, path: string) =>
  page.evaluate((path) => (window as any).next.router.push(path), path);

test.beforeEach(async ({ page }) => {
  test.setTimeout(30 * 1000);
  await page.route("**", (route) => {
    route.continue({
      headers: {
        ...route.request().headers(),
        "x-cf-skip-token": CF_SKIP_TOKEN,
      },
    });
  });
  await page.goto("/new");
  await enterJournalPassword(page);
  await page.waitForSelector('[data-test="network-succeeded"]');
});

test("an entry that can't be saved is kept after leaving it, and saved later", async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as any).isDiskFull = true;
    for (const method of ["put", "add"] as const) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) {
        if ((window as any).isDiskFull) {
          throw new DOMException("Full", "QuotaExceededError");
        }
        return original.apply(this, args);
      };
    }
  });
  const text = `typed on a full disk ${Date.now()}`;
  await typeInEditor(page, text);
  await navigate(page, "/journal");

  const warning = page.getByRole("alert").filter({ hasText: "saved" });
  await expect(warning).toBeVisible();
  await expect(page.locator('[data-test="network-error"]')).toBeVisible();
  await navigate(page, "/settings");
  await expect(warning).toBeVisible();

  await page.evaluate(() => ((window as any).isDiskFull = false));
  await expect(warning).toHaveCount(0);
  await navigate(page, "/journal");
  await expect(listed(page, text)).toHaveCount(1);
});

test("undo doesn't empty an entry that was just opened", async ({ page }) => {
  const text = `not undone ${Date.now()}`;
  await typeInEditor(page, text);
  await navigate(page, "/journal");
  await listed(page, text).click();
  const editor = page.locator(".ql-editor");
  await expect(editor).toContainText(text);

  await editor.click();
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.type("!");
  await expect(editor).toContainText("!");
  await expect(editor).toContainText(text);
});
