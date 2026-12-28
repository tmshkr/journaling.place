import { env } from "@repo/env";
import {
  test,
  expect,
  Browser,
  BrowserContext,
  Page,
} from "@playwright/test";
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
import { requestMailedLink } from "../utils/requestMailedLink";
import { requestMagicLink, signIn } from "../utils/signIn";
import { typeInEditor } from "../utils/typeInEditor";
const { MAILPIT_URL, MONGO_URI, TEST_USER_EMAIL } = env;

let mongoClient: MongoClient;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
});

test.beforeEach(() => {
  test.setTimeout(90 * 1000);
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

// The server allows 20 sign-ins a minute from one address, and only starts to
// count again after a minute without any. These tests use most of them, which
// would leave too few for the next file.
test.afterAll(async () => {
  test.setTimeout(90 * 1000);
  await mongoClient?.close();
  await new Promise((resolve) => setTimeout(resolve, 61 * 1000));
});

const journals = () => mongoClient.db().collection("Journal");
const users = () => mongoClient.db().collection("User");
const sessions = () => mongoClient.db().collection("Session");

const status = (page: Page, name: string) =>
  page.locator(`[data-test="network-${name}"]`);
const listed = (page: Page, text: string) =>
  page.locator('[data-test="JournalList-entry"]', { hasText: text });
const modal = (page: Page, name: string) =>
  page.locator(`[data-test="${name}"]`);
const signedOutPage = (page: Page) =>
  page.locator('[data-test="sign-in-button"]');
const passwordInput = (page: Page) => page.locator("#password");

/** Signs the test user in on a new device, whose sync can be blocked. */
async function openDevice(browser: Browser) {
  const context = await newSignedOutContext(browser);
  contexts.push(context);
  await makeSyncBlockable(context);
  const page = await context.newPage();
  await signIn(page, mongoClient);
  // Not saved, because the session ends with the logout.
  await enterJournalPassword(page, { saveSession: false });
  await expect(status(page, "succeeded")).toBeVisible();
  return page;
}

/** Opens a device with the saved session, for a test that doesn't end it. */
async function openDeviceWithSavedSession(browser: Browser) {
  const page = await newDevice(browser);
  contexts.push(page.context());
  await expect(status(page, "succeeded")).toBeVisible();
  return page;
}

/** Writes an entry, waits until it's on this device, and returns its id. */
async function writeEntry(page: Page, text: string) {
  await navigate(page, "/new");
  await page.waitForURL("**/new");
  await typeInEditor(page, text);
  await navigate(page, "/journal");
  const href = await listed(page, text).getAttribute("href");
  return new ObjectId(href!.split("/").pop()!);
}

const clickLogOut = (page: Page) =>
  page.getByRole("link", { name: "Log Out" }).click();

/** Logs out with an entry that isn't synced. */
async function logOutAnyway(page: Page) {
  await clickLogOut(page);
  await page.getByRole("button", { name: "Log out anyway" }).click();
  await expect(signedOutPage(page)).toBeVisible({ timeout: 15_000 });
}

/** The names of everything stored about keys on this device. */
const storedKeys = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const opening = indexedDB.open("journaling.place");
        opening.onerror = () => reject(opening.error);
        opening.onsuccess = () => {
          const db = opening.result;
          const reading = db
            .transaction("crypto")
            .objectStore("crypto")
            .getAllKeys();
          reading.onsuccess = () => {
            db.close();
            resolve(reading.result.map(String));
          };
        };
      })
  );

const isOnServer = async (id: ObjectId) =>
  (await journals().countDocuments({ _id: id })) === 1;
const waitUntilOnServer = (id: ObjectId) =>
  expect.poll(() => isOnServer(id), { timeout: 15_000 }).toBe(true);

/** Signs an account in that no test has used, and creates its password. */
async function signInAsSomeoneElse(page: Page) {
  const email = `second-${Date.now()}@example.com`;
  await page.goto(await requestMailedLink(page, email));
  await enterJournalPassword(page, { saveSession: false });
  const user = await users().findOne({ email });
  return user!._id;
}

function skipWithoutMailpit() {
  test.skip(
    !MAILPIT_URL,
    "Needs a second account, whose sign-in link is read from the Mailpit of the Docker test stack (MAILPIT_URL)"
  );
}

test("edits kept at logout sync after the same account logs in again", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  await blockSync(page);
  const text = `kept at logout ${Date.now()}`;
  const id = await writeEntry(page, text);

  await clickLogOut(page);
  const warning = modal(page, "LogoutWarning");
  await expect(warning).toContainText("1 entry hasn't synced yet");
  await page.getByRole("button", { name: "Stay logged in" }).click();
  await expect(warning).toHaveCount(0);
  await expect(listed(page, text)).toHaveCount(1);

  await logOutAnyway(page);
  expect(await storedKeys(page)).toEqual([]);
  expect(await isOnServer(id)).toBe(false);

  await unblockSync(page);
  await signIn(page, mongoClient);
  await enterJournalPassword(page, { saveSession: false });
  await waitUntilOnServer(id);
  await expect(modal(page, "PreviousPassword")).toHaveCount(0);
  await navigate(page, "/journal");
  await expect(listed(page, text)).toHaveCount(1);
});

test("another account on the same device never sees or sends them", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const page = await openDevice(browser);
  await blockSync(page);
  const text = `the first account's ${Date.now()}`;
  const id = await writeEntry(page, text);
  await logOutAnyway(page);
  await unblockSync(page);

  const otherUser = await signInAsSomeoneElse(page);
  await expect(status(page, "succeeded")).toBeVisible();
  const othersText = `the second account's ${Date.now()}`;
  const othersId = await writeEntry(page, othersText);
  await waitUntilOnServer(othersId);
  await expect(listed(page, othersText)).toHaveCount(1);
  await expect(listed(page, text)).toHaveCount(0);
  expect(await isOnServer(id)).toBe(false);
  expect(await journals().countDocuments({ authorId: otherUser })).toBe(1);

  // Everything of the second account is synced, so nothing asks.
  await clickLogOut(page);
  await expect(signedOutPage(page)).toBeVisible({ timeout: 15_000 });
  await signIn(page, mongoClient);
  await enterJournalPassword(page, { saveSession: false });
  await waitUntilOnServer(id);
  await navigate(page, "/journal");
  await expect(listed(page, text)).toHaveCount(1);
  await expect(listed(page, othersText)).toHaveCount(0);
});

test("after the password changed elsewhere, the previous password recovers them", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  await blockSync(page);
  const text = `written with the previous password ${Date.now()}`;
  const id = await writeEntry(page, text);
  await logOutAnyway(page);
  await unblockSync(page);

  const other = await openDeviceWithSavedSession(browser);
  await other.goto("/settings");
  await expect(status(other, "succeeded")).toBeVisible();
  await changePassword(other);

  await signIn(page, mongoClient);
  await enterJournalPassword(page, { saveSession: false });
  const prompt = modal(page, "PreviousPassword");
  await expect(prompt).toContainText("1 entry on this device");
  expect(await isOnServer(id)).toBe(false);

  const input = page.locator("#previous_password");
  await input.fill("not the password");
  await page.getByRole("button", { name: "Recover" }).click();
  await expect(prompt).toContainText("None of these entries");
  await input.fill("testpassword");
  await page.getByRole("button", { name: "Recover" }).click();
  await expect(prompt).toHaveCount(0);
  await waitUntilOnServer(id);

  // With the new key, or another device couldn't read it.
  await other.goto("/journal");
  await expect(listed(other, text)).toHaveCount(1);
});

test("switching accounts during a sync leaves no entry in the wrong account", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const page = await openDevice(browser);
  const user = await users().findOne({ email: TEST_USER_EMAIL });
  await blockSync(page);
  const ids: ObjectId[] = [];
  for (const name of ["one", "two", "three"]) {
    ids.push(await writeEntry(page, `switching ${name} ${Date.now()}`));
  }

  // The session is over, but the first tab still has the entries open. It
  // syncs again, with the cookies of whoever is signed in by then, while the
  // second account signs in in another tab.
  await sessions().deleteMany({ userId: user!._id, token: await tokenOf(page) });
  const otherTab = await page.context().newPage();
  const email = `second-${Date.now()}@example.com`;
  const link = await requestMailedLink(otherTab, email);
  await Promise.all([otherTab.goto(link), unblockSync(page)]);
  await enterJournalPassword(otherTab, { saveSession: false });
  await expect(status(otherTab, "succeeded")).toBeVisible();

  await page.bringToFront();
  for (const tab of [page, otherTab]) {
    await tab.goto("/journal");
    await expect(status(tab, "succeeded")).toBeVisible();
    await expect(listed(tab, "switching")).toHaveCount(0);
  }
  const otherUser = await users().findOne({ email });
  expect(await journals().countDocuments({ authorId: otherUser!._id })).toBe(0);
  for (const { authorId } of await journals()
    .find({ _id: { $in: ids } })
    .toArray()) {
    expect(authorId).toEqual(user!._id);
  }

  // None is lost either.
  await clickLogOut(page);
  await expect(signedOutPage(page)).toBeVisible({ timeout: 15_000 });
  await signIn(page, mongoClient);
  await enterJournalPassword(page, { saveSession: false });
  for (const id of ids) await waitUntilOnServer(id);
});

/** The session's token, which its cookie has in front of the signature. */
async function tokenOf(page: Page) {
  const cookies = await page.context().cookies();
  const cookie = cookies.find(({ name }) => name.endsWith("session_token"));
  return decodeURIComponent(cookie!.value).split(".")[0];
}

test("what is typed in another tab counts, and that tab is closed too", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  const otherTab = await page.context().newPage();
  await otherTab.goto("/new");
  await expect(status(otherTab, "succeeded")).toBeVisible();
  await blockSync(page);
  await typeInEditor(otherTab, `typed in another tab ${Date.now()}`);
  await clickLogOut(page);
  await expect(modal(page, "LogoutWarning")).toContainText(
    "1 entry hasn't synced yet"
  );

  await page.getByRole("button", { name: "Log out anyway" }).click();
  for (const tab of [page, otherTab]) {
    await expect(signedOutPage(tab)).toBeVisible({ timeout: 15_000 });
    expect(new URL(tab.url()).pathname).toBe("/");
  }
  expect(await storedKeys(page)).toEqual([]);
});

test("logging out without a connection says so, and changes nothing", async ({
  browser,
}) => {
  const page = await openDeviceWithSavedSession(browser);
  const text = `still here ${Date.now()}`;
  const id = await writeEntry(page, text);
  await waitUntilOnServer(id);
  await page.context().setOffline(true);
  await clickLogOut(page);
  await expect(page.locator('[data-test="logout-failed"]')).toBeVisible();
  await expect(listed(page, text)).toHaveCount(1);

  await page.context().setOffline(false);
  await page.reload();
  await expect(listed(page, text)).toHaveCount(1);
  await expect(passwordInput(page)).toHaveCount(0);
});

test("writing goes on after the session expires, and syncs after signing in again", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  await sessions().deleteMany({ token: await tokenOf(page) });
  // The connection keeps the session that it was opened with.
  await blockSync(page);
  await unblockSync(page);

  await expect(page.locator('[data-test="session-expired"]')).toBeVisible({
    timeout: 15_000,
  });
  const text = `after the session expired ${Date.now()}`;
  const id = await writeEntry(page, text);
  expect(await isOnServer(id)).toBe(false);

  await page.getByRole("link", { name: "sign in again" }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  await page.goto(await requestMagicLink(page, mongoClient));
  await waitUntilOnServer(id);
  await expect(passwordInput(page)).toHaveCount(0);
});

test("every open tab asks for a password that was changed elsewhere, until one has it", async ({
  browser,
}) => {
  const page = await openDeviceWithSavedSession(browser);
  const otherTab = await page.context().newPage();
  await otherTab.goto("/journal");
  await expect(status(otherTab, "succeeded")).toBeVisible();

  const device = await openDeviceWithSavedSession(browser);
  await device.goto("/settings");
  await expect(status(device, "succeeded")).toBeVisible();
  await changePassword(device);

  for (const tab of [page, otherTab]) {
    await expect(passwordInput(tab)).toBeVisible({ timeout: 15_000 });
  }
  await enterJournalPassword(otherTab, { saveSession: false });
  await expect(passwordInput(page)).toHaveCount(0);
  await expect(status(page, "succeeded")).toBeVisible();
});
