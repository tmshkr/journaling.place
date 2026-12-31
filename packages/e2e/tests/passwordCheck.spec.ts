import { env } from "@repo/env";
import { test, expect, Browser, BrowserContext, Page } from "@playwright/test";
import { MongoClient } from "mongodb";
import { changePassword } from "../utils/changePassword";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { navigate } from "../utils/navigate";
import { newSignedOutContext } from "../utils/newSignedOutContext";
import { requestMailedLink } from "../utils/requestMailedLink";
import { typeInEditor } from "../utils/typeInEditor";
const { MAILPIT_URL, MONGO_URI } = env;

// A password is checked against the account and not against its entries, so
// each test needs an account of its own, and a Mailpit to sign in to it.
test.skip(!MAILPIT_URL, "Needs a Mailpit (MAILPIT_URL)");

let mongoClient: MongoClient;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
});

test.beforeEach(() => {
  test.setTimeout(60 * 1000);
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

test.afterAll(() => mongoClient?.close());

const users = () => mongoClient.db().collection("User");
const journals = () => mongoClient.db().collection("Journal");

const passwordInput = (page: Page) => page.locator("#password");
const isOpen = (page: Page) =>
  expect(page.locator('[data-test="network-succeeded"]')).toBeVisible();

/**
 * Signs in to a new account, which has no password yet. From an address of its
 * own (RFC 5737), because only 20 sign-ins a minute are allowed from one.
 */
async function openNewAccount(browser: Browser) {
  const context = await newSignedOutContext(browser);
  contexts.push(context);
  await context.route("**", (route) =>
    route.fallback({
      headers: {
        ...route.request().headers(),
        "cf-connecting-ip": "198.51.100.1",
      },
    })
  );
  const page = await context.newPage();
  const email = `check-${crypto.randomUUID()}@example.com`;
  await page.goto(await requestMailedLink(page, email));
  await passwordInput(page).waitFor();
  return { page, email };
}

/** Opens a device with the same session and nothing stored on it. */
async function openSecondDevice(browser: Browser, first: Page) {
  const context = await newSignedOutContext(browser);
  contexts.push(context);
  await context.addCookies(await first.context().cookies());
  const page = await context.newPage();
  await page.goto("/journal");
  await passwordInput(page).waitFor();
  return page;
}

/**
 * Has the page load the session again, as it does when the user comes back to
 * it, unless it has just done that.
 */
const lookAt = (page: Page) =>
  expect(async () => {
    const reloaded = page.waitForResponse("**/api/auth/get-session", {
      timeout: 1000,
    });
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange"))
    );
    await reloaded;
  }).toPass({ timeout: 15_000 });

async function submitPassword(page: Page, password: string) {
  await passwordInput(page).fill(password);
  await page.locator("#password_submit").click();
}

async function confirmPassword(page: Page, password: string) {
  await page.locator("#confirm_password").fill(password);
  await page.locator("#password_submit").click();
}

async function expectOnlyRightPasswordOpens(page: Page) {
  await submitPassword(page, "not the password");
  await expect(page.getByText("Incorrect password.")).toBeVisible();
  await submitPassword(page, "testpassword");
  await expect(passwordInput(page)).toHaveCount(0);
  await isOpen(page);
}

test("a second device refuses a wrong password though there are no entries", async ({
  browser,
}) => {
  const { page } = await openNewAccount(browser);
  await enterJournalPassword(page, { saveSession: false });
  await isOpen(page);

  await expectOnlyRightPasswordOpens(await openSecondDevice(browser, page));
});

test("an account without a check gets one, and then refuses a wrong password after its entries are deleted", async ({
  browser,
}) => {
  const { page, email } = await openNewAccount(browser);
  await enterJournalPassword(page, { saveSession: false });
  await isOpen(page);
  const { _id } = (await users().findOne({ email }))!;
  await navigate(page, "/new");
  await page.waitForURL("**/new");
  await typeInEditor(page, "text");
  await expect.poll(() => journals().countDocuments({ authorId: _id })).toBe(1);

  // As if it was made by a version of the app without checks.
  await users().updateOne({ _id }, { $unset: { keyCheck: "" } });
  await page.goto("/journal");
  await expect
    .poll(async () => (await users().findOne({ _id }))!.keyCheck)
    .toBeTruthy();
  await expect(passwordInput(page)).toHaveCount(0);

  await journals().deleteMany({ authorId: _id });
  await expectOnlyRightPasswordOpens(await openSecondDevice(browser, page));
});

test("a password that nothing can check has to be entered twice", async ({
  browser,
}) => {
  const { page: first, email } = await openNewAccount(browser);
  await enterJournalPassword(first, { saveSession: false });
  await isOpen(first);
  // As if it was made by a version of the app without checks.
  await users().updateOne({ email }, { $unset: { keyCheck: "" } });
  const page = await openSecondDevice(browser, first);
  // Or it could give the account a check.
  await first.context().close();
  const hasCheck = async () => !!(await users().findOne({ email }))!.keyCheck;

  await submitPassword(page, "a typo");
  await expect(page.getByText("no entries yet to check")).toBeVisible();
  await expect(page.locator("#confirm_password")).toBeFocused();
  await confirmPassword(page, "testpassword");
  await expect(page.getByText("Passwords do not match.")).toBeVisible();
  expect(await hasCheck()).toBe(false);
  // Nothing is stored here either, or it would open.
  await page.reload();
  await passwordInput(page).waitFor();

  await submitPassword(page, "testpassword");
  await confirmPassword(page, "a typo");
  await page.getByRole("button", { name: "Try Again" }).click();
  await submitPassword(page, "testpassword");
  await confirmPassword(page, "testpassword");
  await expect(page.locator("#confirm_password")).toHaveCount(0);
  await isOpen(page);
  expect(await hasCheck()).toBe(true);

  const third = await openSecondDevice(browser, page);
  await submitPassword(third, "a typo");
  await expect(third.getByText("Incorrect password.")).toBeVisible();
  await submitPassword(third, "testpassword");
  await expect(passwordInput(third)).toHaveCount(0);
  await isOpen(third);
});

test("the confirming step ends if the password is changed elsewhere", async ({
  browser,
}) => {
  const { page: first, email } = await openNewAccount(browser);
  await enterJournalPassword(first, { saveSession: false });
  await isOpen(first);
  const { salt, keyCheck } = (await users().findOne({ email }))!;
  await users().updateOne({ email }, { $unset: { keyCheck: "" } });
  const page = await openSecondDevice(browser, first);
  await submitPassword(page, "a typo");
  await page.locator("#confirm_password").waitFor();

  await users().updateOne({ email }, { $set: { keyCheck } });
  await first.goto("/settings");
  await isOpen(first);
  await changePassword(first);
  expect((await users().findOne({ email }))!.salt).not.toEqual(salt);
  await lookAt(page);
  await expect(passwordInput(page)).toHaveValue("");
  await expectOnlyRightPasswordOpens(page);
});

test("a session that ends before the password is confirmed says that nothing can be written", async ({
  browser,
}) => {
  const { page: first, email } = await openNewAccount(browser);
  await enterJournalPassword(first, { saveSession: false });
  await isOpen(first);
  const { _id } = (await users().findOne({ email }))!;
  await users().updateOne({ _id }, { $unset: { keyCheck: "" } });
  const page = await openSecondDevice(browser, first);
  await first.context().close();
  await submitPassword(page, "testpassword");
  await page.locator("#confirm_password").waitFor();

  // The connection keeps the session that it was opened with.
  await mongoClient.db().collection("Session").deleteMany({ userId: _id });
  await confirmPassword(page, "testpassword");
  const notice = page.locator('[data-test="session-expired"]');
  await expect(notice).toContainText("before your journal could be opened");
  await navigate(page, "/new");
  await page.waitForURL("**/new");
  await expect(page.locator(".ql-editor")).toHaveAttribute(
    "contenteditable",
    "false"
  );

  // The password was right, and is known here now.
  await page.goto(await requestMailedLink(page, email));
  await isOpen(page);
  await expect(passwordInput(page)).toHaveCount(0);
  await navigate(page, "/new");
  await page.waitForURL("**/new");
  await typeInEditor(page, "after signing in again");
  await expect.poll(() => journals().countDocuments({ authorId: _id })).toBe(1);
});

for (const looksAgain of [false, true]) {
  const when = looksAgain ? " and is looked at again" : "";
  test(`a device that is still creating a password${when} hears of another's`, async ({
    browser,
  }) => {
    const { page } = await openNewAccount(browser);
    const second = await openSecondDevice(browser, page);
    await enterJournalPassword(page, { saveSession: false });
    await isOpen(page);
    if (looksAgain) {
      await lookAt(second);
    }
    await submitPassword(second, "another password");
    await confirmPassword(second, "another password");
    await expect(
      second.getByText("Your account already has another password.")
    ).toBeVisible();
    await expectOnlyRightPasswordOpens(second);
  });
}

test("two devices that create a password at once end up with one", async ({
  browser,
}) => {
  const { page } = await openNewAccount(browser);
  const second = await openSecondDevice(browser, page);
  await submitPassword(second, "another password");
  await second.locator("#confirm_password").fill("another password");

  await enterJournalPassword(page, { saveSession: false });
  await isOpen(page);
  await second.locator("#password_submit").click();
  await expect(
    second.getByText("Your account already has another password.")
  ).toBeVisible();

  await expectOnlyRightPasswordOpens(second);
});

// From before there were checks, when an account without entries accepted any
// password on another device.
test("a password that wrote entries still opens them after a logout, though the check is another's", async ({
  browser,
}) => {
  const { page: first, email } = await openNewAccount(browser);
  await enterJournalPassword(first, { saveSession: false });
  await isOpen(first);
  const { _id, keyCheck } = (await users().findOne({ email }))!;
  expect(keyCheck).toBeTruthy();
  await users().updateOne({ _id }, { $unset: { keyCheck: "" } });
  const page = await openSecondDevice(browser, first);
  await first.context().close();
  await submitPassword(page, "mistyped");
  await confirmPassword(page, "mistyped");
  await expect(passwordInput(page)).toHaveCount(0);
  await isOpen(page);
  // This device gives the account a check too, but the first one was first.
  expect((await users().findOne({ _id }))!.keyCheck).toBeTruthy();
  await users().updateOne({ _id }, { $set: { keyCheck } });

  await navigate(page, "/new");
  await page.waitForURL("**/new");
  await typeInEditor(page, "written with the mistyped password");
  await expect.poll(() => journals().countDocuments({ authorId: _id })).toBe(1);
  await isOpen(page);
  await page.getByRole("link", { name: "Log Out" }).click();
  await expect(page.locator('[data-test="sign-in-button"]')).toBeVisible({
    timeout: 15_000,
  });

  await page.goto(await requestMailedLink(page, email));
  await passwordInput(page).waitFor();
  await submitPassword(page, "a third password");
  await expect(page.getByText("Incorrect password.")).toBeVisible();
  await submitPassword(page, "mistyped");
  await expect(passwordInput(page)).toHaveCount(0);
  await isOpen(page);
  await navigate(page, "/journal");
  await expect(
    page.locator('[data-test="JournalList-entry"]', {
      hasText: "written with the mistyped password",
    })
  ).toHaveCount(1);
});

test("the session never has the check", async ({ browser }) => {
  const { page } = await openNewAccount(browser);
  await enterJournalPassword(page, { saveSession: false });
  await isOpen(page);
  const response = await page.request.get("/api/auth/get-session");
  const { user } = await response.json();
  expect(user.salt).toBeTruthy();
  expect(user).not.toHaveProperty("keyCheck");
});
