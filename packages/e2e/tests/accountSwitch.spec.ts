import { env } from "@repo/env";
import {
  test,
  expect,
  Browser,
  BrowserContext,
  Page,
  Request,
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
import { setText } from "../utils/setText";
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
  testCount++;
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});

test.afterAll(() => mongoClient?.close());

let testCount = 0;

/**
 * The server allows 20 sign-ins a minute from one address, and only starts to
 * count again after a minute without any. These tests need more, so each one
 * comes from an address of its own, out of those that are reserved for
 * documentation (RFC 5737). That only works on the Docker test stack, the one
 * with a Mailpit: a deployed app gets this header from Cloudflare.
 */
async function useOwnAddress(context: BrowserContext) {
  if (!MAILPIT_URL) return;
  await context.route("**", (route) =>
    route.fallback({
      headers: { ...route.request().headers(), "cf-connecting-ip": `192.0.2.${testCount}` },
    })
  );
}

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
  await useOwnAddress(context);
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

/** Opens a page in another browser, where nobody is signed in. */
async function openSignedOut(browser: Browser) {
  const context = await newSignedOutContext(browser);
  contexts.push(context);
  await useOwnAddress(context);
  return context.newPage();
}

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

  await navigate(page, "/settings");
  await expect(page.getByText("Sign in again to change")).toHaveCount(2);
  await expect(page.locator('[data-test="update-password"]')).toBeDisabled();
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

/**
 * Keeps the tab's request to sign out from ever being sent, or answered. A route
 * handler that holds it can't do that: when the tab is closed, the browser sends
 * such a request on to the server.
 *
 * This loads the page again, because Better Auth keeps the `fetch` that it finds
 * then.
 *
 * @returns `asked` resolves once the tab has made the request.
 */
async function dropSignOut(tab: Page) {
  await tab.addInitScript(() => {
    const { fetch } = window;
    window.fetch = (input, init) => {
      const { url = String(input) } = input as { url?: string };
      if (!url.includes("/api/auth/sign-out")) return fetch(input, init);
      Object.assign(window, { hasAskedToSignOut: true });
      return new Promise(() => {});
    };
  });
  await tab.reload();
  await expect(status(tab, "succeeded")).toBeVisible();
  // In an object, or awaiting this function would wait for it.
  return {
    asked: tab.waitForFunction(() => (window as any).hasAskedToSignOut),
  };
}

test("closing the tab while logging out still removes the keys, if the session ended", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  const context = page.context();
  const text = `before closing the tab ${Date.now()}`;
  await waitUntilOnServer(await writeEntry(page, text));

  const token = await tokenOf(page);
  const countSessions = () => sessions().countDocuments({ token });

  /** Logs out, and closes the tab before it has the server's answer. */
  async function closeWhileLoggingOut(tab: Page, { isSent }: { isSent: boolean }) {
    const asked = isSent
      ? new Promise<void>((resolve, reject) =>
          tab.route("**/api/auth/sign-out", (route) =>
            route.fetch().then(() => resolve(), reject)
          )
        )
      : (await dropSignOut(tab)).asked;
    await clickLogOut(tab);
    await asked;
    await tab.close();
  }

  // The server never gets the request, so the user is still logged in.
  await closeWhileLoggingOut(page, { isSent: false });
  expect(await countSessions()).toBe(1);
  const nextTab = await context.newPage();
  await nextTab.goto("/journal");
  await expect(listed(nextTab, text)).toHaveCount(1);
  expect(await storedKeys(nextTab)).not.toEqual([]);
  // Nor has it got the request since.
  expect(await countSessions()).toBe(1);

  await closeWhileLoggingOut(nextTab, { isSent: true });
  expect(await countSessions()).toBe(0);
  const lastTab = await context.newPage();
  await lastTab.goto("/");
  await expect(signedOutPage(lastTab)).toBeVisible();
  await expect.poll(() => storedKeys(lastTab)).toEqual([]);
});

test("a link for another account is refused while signed in, and works after logging out", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const page = await openDevice(browser);
  const token = await tokenOf(page);
  const email = `second-${Date.now()}@example.com`;
  const link = await requestMailedLink(await openSignedOut(browser), email);

  const requests: Request[] = [];
  page.on("request", (request) => requests.push(request));
  await page.goto(link);
  const message = modal(page, "other-account");
  const both = `You're signed in as ${TEST_USER_EMAIL}. Log out to sign in as ${email}.`;
  await expect(message).toContainText(both);
  expect(decodeURIComponent(page.url())).not.toContain("@");
  // The page's address has the link's token, which a proxy could log.
  const loaded = requests.filter((request) => !request.isNavigationRequest());
  expect(loaded).not.toHaveLength(0);
  for (const request of loaded) {
    const { referer } = await request.allHeaders();
    expect(referer ?? "").not.toContain("token");
  }
  await page.reload();
  await expect(message).toContainText(both);
  expect(await tokenOf(page)).toBe(token);
  expect(await sessions().countDocuments({ token })).toBe(1);
  expect(await users().countDocuments({ email })).toBe(0);
  await page.getByRole("link", { name: "Back to my journal" }).click();
  await page.waitForURL("**/journal");
  await expect(status(page, "succeeded")).toBeVisible();
  await expect(passwordInput(page)).toHaveCount(0);

  await page.goto(link);
  const refusedUrl = page.url();
  const logOut = message.getByRole("button", { name: "Log out" });
  // In the left half beside the sidebar too, or a second click could land on
  // "Log out anyway" if something isn't synced.
  await page.setViewportSize({ width: 768, height: 900 });
  for (const text of ["wide", "large", "usual"] as const) {
    await setText(page, text);
    const { x, width } = (await logOut.boundingBox())!;
    expect(x + width).toBeLessThanOrEqual(768 / 2);
  }
  await logOut.click();
  await expect(signedOutPage(page)).toBeVisible({ timeout: 15_000 });
  await page.goto(refusedUrl);
  await expect(message).toContainText(`To sign in as ${email}, open the link`);

  await page.goto(link);
  await enterJournalPassword(page, { saveSession: false });
  expect(await users().countDocuments({ email })).toBe(1);
  await page.goto(refusedUrl);
  await expect(message).toContainText("This sign-in link is no longer valid");
});

test("a link for the same account still works", async ({ browser }) => {
  const page = await openDevice(browser);
  const keys = await storedKeys(page);
  const token = await tokenOf(page);
  await page.goto(
    await requestMagicLink(await openSignedOut(browser), mongoClient)
  );
  await expect(status(page, "succeeded")).toBeVisible();
  expect(await tokenOf(page)).not.toBe(token);
  await expect(passwordInput(page)).toHaveCount(0);
  expect(await storedKeys(page)).toEqual(keys);
});

test("after another account signed in, the first one's keys are gone, and its entries open again with its password", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const page = await openDevice(browser);
  await blockSync(page);
  const text = `before another account signed in ${Date.now()}`;
  const id = await writeEntry(page, text);
  const isKey = (name: string) => name.startsWith("keyring:");
  const firstKeys = (await storedKeys(page)).filter(isKey);
  expect(firstKeys).toHaveLength(1);

  // The session is over, but nobody has logged out.
  await sessions().deleteMany({ token: await tokenOf(page) });
  await unblockSync(page);
  await expect(modal(page, "session-expired")).toBeVisible({ timeout: 15_000 });
  expect((await storedKeys(page)).filter(isKey)).toEqual(firstKeys);

  const otherTab = await page.context().newPage();
  await signInAsSomeoneElse(otherTab);
  await expect(status(otherTab, "succeeded")).toBeVisible();
  const keys = (await storedKeys(otherTab)).filter(isKey);
  expect(keys).toHaveLength(1);
  expect(keys).not.toEqual(firstKeys);
  await expect(listed(page, text)).toHaveCount(0);
  await navigate(otherTab, "/journal");
  await expect(listed(otherTab, text)).toHaveCount(0);
  expect(await isOnServer(id)).toBe(false);

  await clickLogOut(otherTab);
  await expect(signedOutPage(otherTab)).toBeVisible({ timeout: 15_000 });
  await signIn(otherTab, mongoClient);
  await enterJournalPassword(otherTab, { saveSession: false });
  await waitUntilOnServer(id);
  await navigate(otherTab, "/journal");
  await expect(listed(otherTab, text)).toHaveCount(1);
});

/** Makes storing entries fail in a tab, as a full disk does, until it's undone. */
const setDiskFull = (page: Page, isFull: boolean) =>
  page.evaluate((isFull) => {
    const state = window as unknown as { isFull?: boolean };
    if (state.isFull === undefined) {
      for (const name of ["put", "add"] as const) {
        const write = IDBObjectStore.prototype[name];
        IDBObjectStore.prototype[name] = function (...args) {
          // The keys are in the other database.
          const isEntry = this.transaction.db.name !== "journaling.place";
          if (state.isFull && isEntry) {
            throw new DOMException("Full", "QuotaExceededError");
          }
          return write.apply(this, args);
        };
      }
    }
    state.isFull = isFull;
  }, isFull);

/**
 * Types text that a tab can't store, ends the session, and signs another
 * account in in a second tab, which waits for the first one. Then the first tab
 * is shown, and finds out who is signed in.
 */
async function openWithUnsavedText(browser: Browser, text: string) {
  const page = await openDevice(browser);
  await navigate(page, "/new");
  await page.waitForURL("**/new");
  await setDiskFull(page, true);
  await typeInEditor(page, text);
  await expect(page.getByText("aren't saved yet")).toBeVisible();

  await sessions().deleteMany({ token: await tokenOf(page) });
  const otherTab = await page.context().newPage();
  const email = `second-${Date.now()}@example.com`;
  await otherTab.goto(await requestMailedLink(otherTab, email));
  await expect(modal(otherTab, "other-account-text")).toBeVisible({
    timeout: 15_000,
  });
  await page.bringToFront();
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange"))
  );
  const notice = modal(page, "unsaved-text-of-account");
  await expect(notice).toBeVisible();
  return { page, otherTab, email, notice };
}

const editor = (page: Page) => page.locator(".ql-editor");

test("a tab keeps its account's text on screen while it can't be saved, though another one has signed in", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const text = `couldn't be saved ${Date.now()}`;
  const { page, otherTab, email, notice } = await openWithUnsavedText(
    browser,
    text
  );
  await expect(notice).toContainText(TEST_USER_EMAIL);
  await expect(notice).toContainText(email);
  await expect(editor(page)).toHaveText(text);
  await expect(passwordInput(page)).toHaveCount(0);
  await editor(page).selectText();
  expect(await page.evaluate(() => String(getSelection()))).toContain(text);
  // The next account can't write yet, and nothing of the last one is removed.
  await expect(editor(otherTab)).toHaveAttribute("contenteditable", "false");
  await page.waitForTimeout(5000);
  await expect(editor(page)).toHaveText(text);
  expect(await storedKeys(page)).toContain("key");

  await setDiskFull(page, false);
  await expect(passwordInput(page)).toBeVisible({ timeout: 15_000 });
  await expect(editor(page)).not.toContainText(text);
  await enterJournalPassword(otherTab, { saveSession: false });
  await expect(editor(otherTab)).toHaveAttribute("contenteditable", "true");

  await clickLogOut(otherTab);
  await expect(signedOutPage(otherTab)).toBeVisible({ timeout: 15_000 });
  await signIn(otherTab, mongoClient);
  await enterJournalPassword(otherTab, { saveSession: false });
  await navigate(otherTab, "/journal");
  await expect(listed(otherTab, text)).toHaveCount(1);
});

test("text of the last account can be discarded, after asking once more", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const text = `not needed ${Date.now()}`;
  const { page, otherTab, notice } = await openWithUnsavedText(browser, text);
  const token = await tokenOf(page);
  const keep = notice.getByRole("button", { name: "Keep the text" });

  // Logging out would end the other account's session.
  await clickLogOut(page);
  await expect(notice).toContainText("can't be brought back");
  await expect(editor(page)).toHaveText(text);
  await keep.click();
  await expect(modal(page, "LogoutWarning")).toHaveCount(0);
  expect(await sessions().countDocuments({ token })).toBe(1);

  await notice.getByRole("button", { name: "Discard the text" }).click();
  await expect(notice).toContainText("can't be brought back");
  await expect(editor(page)).toHaveText(text);
  await notice.getByRole("button", { name: "Discard the text" }).click();
  await expect(passwordInput(page)).toBeVisible({ timeout: 15_000 });
  await expect(editor(page)).not.toContainText(text);
  await enterJournalPassword(otherTab, { saveSession: false });
  await expect(status(otherTab, "succeeded")).toBeVisible();
});

test("a double click or a held key doesn't discard the text of the last account", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const text = `only here ${Date.now()}`;
  const { page, notice } = await openWithUnsavedText(browser, text);
  const discard = notice.getByRole("button", { name: "Discard the text" });
  const keep = notice.getByRole("button", { name: "Keep the text" });

  for (const width of [320, 375, 768, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const before = (await discard.boundingBox())!;
    await discard.dblclick({ delay: 40 });
    await expect(notice.getByText("can't be brought back")).toBeVisible();
    await expect(keep).toBeFocused();
    // Also for a second tap that doesn't count as a double one.
    expect(await keep.boundingBox()).toEqual(before);
    await keep.click();
    await expect(keep).toHaveCount(0);
  }

  await discard.focus();
  // Without being let go, which repeats it.
  for (let count = 0; count < 4; count++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(keep).toBeFocused();
  await expect(editor(page)).toHaveText(text);
});

test("what needs the session says so while another account has it", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const { page } = await openWithUnsavedText(browser, `kept ${Date.now()}`);
  await navigate(page, "/settings");
  await expect(page.getByText("another account is signed in")).toHaveCount(2);
  await expect(page.locator('[data-test="update-password"]')).toBeDisabled();
  await expect(page.getByRole("switch")).toBeDisabled();
});

test("an account whose journal never opened isn't told that its text is saved", async ({
  browser,
}) => {
  skipWithoutMailpit();
  const { otherTab } = await openWithUnsavedText(browser, `kept ${Date.now()}`);
  await sessions().deleteMany({ token: await tokenOf(otherTab) });
  await otherTab.waitForTimeout(5500);
  await otherTab.bringToFront();
  await otherTab.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange"))
  );
  const expired = modal(otherTab, "session-expired");
  await expect(expired).toContainText("sign in again");
  await expect(expired).not.toContainText("is saved on this device");
  await expect(modal(otherTab, "other-account-text")).toHaveCount(0);
  await expect(editor(otherTab)).toHaveAttribute("contenteditable", "false");
});

test("the dialog that asks for the password has a way out", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  await blockSync(page);
  const text = `kept while the password is asked for ${Date.now()}`;
  const id = await writeEntry(page, text);
  await logOutAnyway(page);
  await signIn(page, mongoClient);
  await expect(passwordInput(page)).toBeVisible();

  const logOut = page.getByRole("button", { name: "Log out", exact: true });
  await logOut.click();
  const warning = modal(page, "LogoutWarning");
  await expect(warning).toContainText("1 entry hasn't synced yet");
  const stay = page.getByRole("button", { name: "Stay logged in" });
  await expect(stay).toBeFocused();
  await stay.click();
  await expect(warning).toHaveCount(0);
  await expect(passwordInput(page)).toBeFocused();

  // A second click on "Log out", however late, must not log out anyway.
  const anyway = page.getByRole("button", { name: "Log out anyway" });
  // Whatever opens the warning is in the left half, and that button in the right.
  for (const width of [320, 375, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const text of ["wide", "large", "usual"] as const) {
      await setText(page, text);
      const before = (await logOut.boundingBox())!;
      expect(before.x + before.width).toBeLessThan(width / 2);
      await logOut.dblclick({ delay: 40 });
      await expect(stay).toBeFocused();
      const after = (await anyway.boundingBox())!;
      expect(after.x).toBeGreaterThan(width / 2);
      await stay.click();
      await expect(warning).toHaveCount(0);
    }
  }

  await logOut.click();
  await anyway.click();
  await expect(signedOutPage(page)).toBeVisible({ timeout: 15_000 });

  await unblockSync(page);
  await signIn(page, mongoClient);
  await enterJournalPassword(page, { saveSession: false });
  await waitUntilOnServer(id);

  // On a phone, the drawer has a "Log Out" that opens the warning too.
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "Open sidebar" }).click();
  const link = page.getByRole("link", { name: "Log Out" });
  // Once the drawer has stopped. Its links start 20 pixels from the edge.
  await expect.poll(async () => (await link.boundingBox())!.x).toBe(20);
  for (const text of ["wide", "large"] as const) {
    await setText(page, text);
    const { x, width } = (await link.boundingBox())!;
    expect(x + width).toBeLessThanOrEqual(320 / 2);
  }
});

test("a tab that is too busy to answer may have text, which the user is told", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  const busyTab = await page.context().newPage();
  await busyTab.goto("/new");
  await expect(status(busyTab, "succeeded")).toBeVisible();
  const text = `typed in a busy tab ${Date.now()}`;
  await typeInEditor(busyTab, text);
  // Before the text is stored, and for longer than the other tab waits.
  await busyTab.evaluate(() => {
    setTimeout(() => {
      const end = performance.now() + 15_000;
      while (performance.now() < end);
    });
  });

  await clickLogOut(page);
  const warning = modal(page, "LogoutWarning");
  await expect(warning).toContainText("Another tab may have unsaved text", {
    timeout: 14_000,
  });
  await page.getByRole("button", { name: "Stay logged in" }).click();

  // Nothing is lost, and it can be written in again.
  await expect(busyTab.locator(".ql-editor")).toHaveAttribute(
    "contenteditable",
    "true",
    { timeout: 25_000 }
  );
  await navigate(busyTab, "/journal");
  await expect(listed(busyTab, text)).toHaveCount(1);
});

test("Back after a logout doesn't lead to a page that it closed", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  const otherTab = await page.context().newPage();
  for (const path of ["/journal", "/settings"]) {
    await otherTab.goto(path);
    await expect(status(otherTab, "succeeded")).toBeVisible();
  }
  await clickLogOut(page);
  for (const tab of [page, otherTab]) {
    await expect(signedOutPage(tab)).toBeVisible({ timeout: 15_000 });
  }
  await otherTab.goBack();
  await expect(signedOutPage(otherTab)).toBeVisible();
  await otherTab.goForward();
  await expect(signedOutPage(otherTab)).toBeVisible();
});

test("a logout whose answer is lost closes its tab, if another tab knew first", async ({
  browser,
}) => {
  const page = await openDevice(browser);
  const text = `an answer that is lost ${Date.now()}`;
  await waitUntilOnServer(await writeEntry(page, text));
  const otherTab = await page.context().newPage();
  await otherTab.goto("/journal");
  await expect(listed(otherTab, text)).toHaveCount(1);

  // Better Auth asks for the session when a tab is shown, but not again within
  // 5 seconds.
  await otherTab.waitForTimeout(5500);

  await page.route("**/api/auth/sign-out", async (route) => {
    await route.fetch();
    await otherTab.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange"))
    );
    // It has found that there is none, and leaves.
    await signedOutPage(otherTab).waitFor();
    await route.abort();
  });
  await clickLogOut(page);

  await expect(signedOutPage(page)).toBeVisible({ timeout: 25_000 });
  await expect.poll(() => storedKeys(page)).toEqual([]);
});
