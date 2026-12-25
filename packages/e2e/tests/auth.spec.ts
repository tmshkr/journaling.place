import { test, expect } from "@playwright/test";
import { MongoClient } from "mongodb";
import { newSignedInPage } from "../utils/newSignedInPage";
import { requestMagicLink } from "../utils/signIn";
import { typeInEditor } from "../utils/typeInEditor";
const { MONGO_URI, TEST_USER_EMAIL } = process.env;

let mongoClient: MongoClient;

test.beforeAll(async () => {
  if (!MONGO_URI) throw new Error("MONGO_URI is not defined");
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
});

test.afterAll(async () => {
  await mongoClient?.close();
});

async function countJournals() {
  const db = mongoClient.db();
  const user = await db.collection("User").findOne({ email: TEST_USER_EMAIL });
  return db.collection("Journal").countDocuments({ authorId: user?._id });
}

test("a magic link works only once", async ({ browser, baseURL }) => {
  const signedOut = { baseURL, storageState: { cookies: [], origins: [] } };
  const context = await browser.newContext(signedOut);
  const page = await context.newPage();
  const link = await requestMagicLink(page, mongoClient);
  await expect(page.locator('[data-test="sign-in-sent"]')).toBeVisible();

  await page.goto(link);
  await expect(page.locator('[data-test="app-shell"]')).toBeVisible();

  const otherContext = await browser.newContext(signedOut);
  const otherPage = await otherContext.newPage();
  await otherPage.goto(link);
  await expect(otherPage.locator('[data-test="sign-in-error"]')).toBeVisible();
  const session = await otherPage.request.get("/api/auth/get-session");
  expect(await session.json()).toBeNull();

  await context.close();
  await otherContext.close();
});

// NextAuth stored the date it verified the address, and Better Auth's own
// field is missing. Such a user takes a different path through the sign-in.
test("a user from before Better Auth can sign in", async ({ browser }) => {
  const users = mongoClient.db().collection("User");
  const before = await users.findOneAndUpdate(
    { email: TEST_USER_EMAIL },
    { $set: { emailVerified: new Date() }, $unset: { isEmailVerified: "" } }
  );

  const page = await newSignedInPage(browser, mongoClient);
  await expect(page.locator('[data-test="app-shell"]')).toBeVisible();

  const after = await users.findOne({ email: TEST_USER_EMAIL });
  expect(after?._id).toEqual(before?._id);
  expect(after?.isEmailVerified).toBe(true);
  await page.context().close();
});

test("logging out ends the session on the server", async ({ browser }) => {
  const page = await newSignedInPage(browser, mongoClient);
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
// it saved couldn't be decrypted with the new password.
test("a tab opened before a password change can't save", async ({
  browser,
}) => {
  test.setTimeout(45 * 1000);
  const staleTab = await newSignedInPage(browser, mongoClient);
  await staleTab.goto("/new");
  await staleTab.waitForSelector('[data-test="network-succeeded"]');

  const settingsTab = await staleTab.context().newPage();
  await settingsTab.goto("/settings");
  await settingsTab.waitForSelector('[data-test="network-succeeded"]');
  await settingsTab.fill('[data-test="current-password"]', "testpassword");
  await settingsTab.fill('[data-test="new-password"]', "testpassword");
  await settingsTab.fill('[data-test="confirm-password"]', "testpassword");
  await settingsTab.click('[data-test="update-password"]');
  await settingsTab.waitForSelector('[data-test="update-password-success"]');

  const before = await countJournals();
  await staleTab.bringToFront();
  await typeInEditor(staleTab, "encrypted with the old key");
  await staleTab.waitForTimeout(3000);
  expect(await countJournals()).toBe(before);

  // A tab with the new key can save.
  await settingsTab.goto("/new");
  await settingsTab.waitForSelector('[data-test="network-succeeded"]');
  await typeInEditor(settingsTab, "encrypted with the new key");
  await expect.poll(countJournals).toBe(before + 1);

  await staleTab.context().close();
});
