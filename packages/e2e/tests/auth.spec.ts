import { env } from "@repo/env";
import { test, expect } from "@playwright/test";
import { Database } from "../utils/database";
import { changePassword } from "../utils/changePassword";
import { newDevice } from "../utils/newDevice";
import { newSignedInPage } from "../utils/newSignedInPage";
import { newSignedOutContext } from "../utils/newSignedOutContext";
import { openMagicLink, requestMagicLink } from "../utils/signIn";
import { typeInEditor } from "../utils/typeInEditor";
const { TEST_USER_EMAIL } = env;

let database: Database;

test.beforeAll(async () => {
  database = new Database();
});

test.afterAll(async () => {
  await database?.close();
});

async function countJournals() {
  const user = await database.users.find({ email: TEST_USER_EMAIL });
  return database.journals.count({ authorId: user!.id });
}

test("a magic link works only once", async ({ browser }) => {
  const context = await newSignedOutContext(browser);
  const page = await context.newPage();
  const link = await requestMagicLink(page, database);
  await expect(page.locator('[data-test="sign-in-sent"]')).toBeVisible();

  await openMagicLink(page, link);
  await expect(page.locator('[data-test="app-shell"]')).toBeVisible();

  const otherContext = await newSignedOutContext(browser);
  const otherPage = await otherContext.newPage();
  await openMagicLink(otherPage, link);
  await expect(otherPage.locator('[data-test="sign-in-error"]')).toBeVisible();
  const session = await otherPage.request.get("/api/auth/get-session");
  expect(await session.json()).toBeNull();

  await context.close();
  await otherContext.close();
});

// Such a user takes a different path through the sign-in.
test("a user whose address isn't verified yet can sign in", async ({
  browser,
}) => {
  const before = await database.users.find({ email: TEST_USER_EMAIL });
  await database.unverifyEmail(before!.id);

  const page = await newSignedInPage(browser, database);
  await expect(page.locator('[data-test="app-shell"]')).toBeVisible();

  const after = await database.users.find({ email: TEST_USER_EMAIL });
  expect(after?.id).toEqual(before?.id);
  expect(after?.emailVerified).toBe(true);
  await page.context().close();
});

test("logging out ends the session on the server", async ({ browser }) => {
  const page = await newSignedInPage(browser, database);
  const cookies = await page.context().cookies();
  const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const getSession = async () => {
    const res = await page.request.get("/api/auth/get-session", {
      headers: { cookie },
    });
    return res.json();
  };
  expect((await getSession()).user.email).toBe(TEST_USER_EMAIL);

  await page.getByRole("link", { name: "Log Out" }).click();
  await expect(page.locator('[data-test="sign-in-button"]')).toBeVisible();

  // Even for someone who kept a copy of the cookie.
  expect(await getSession()).toBeNull();
  await page.context().close();
});

// Both tabs share a session, but the open one still has the old key. An entry
// that the server took with it couldn't be decrypted with the new password.
test("a tab opened before a password change saves with the new key", async ({
  browser,
}) => {
  test.setTimeout(45 * 1000);
  const openTab = await newSignedInPage(browser, database);
  await openTab.goto("/new");
  await openTab.waitForSelector('[data-test="network-succeeded"]');

  const settingsTab = await openTab.context().newPage();
  await settingsTab.goto("/settings");
  await settingsTab.waitForSelector('[data-test="network-succeeded"]');
  await changePassword(settingsTab);

  const before = await countJournals();
  await openTab.bringToFront();
  const text = `typed in the open tab ${Date.now()}`;
  await typeInEditor(openTab, text);
  await expect.poll(countJournals).toBe(before + 1);
  await expect(openTab.locator("#password")).toHaveCount(0);

  // A device that only has the new key can read it.
  const device = await newDevice(browser);
  await device.goto("/journal");
  await expect(
    device.locator('[data-test="JournalList-entry"]', { hasText: text })
  ).toHaveCount(1);

  await device.context().close();
  await openTab.context().close();
});
