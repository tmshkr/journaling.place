import { randomBytes } from "crypto";
import { test, expect, Browser } from "@playwright/test";
import { Binary, MongoClient, ObjectId } from "mongodb";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { signIn } from "../utils/signIn";
import { typeInEditor } from "../utils/typeInEditor";
const { CF_SKIP_TOKEN, MONGO_URI, TEST_USER_EMAIL } = process.env;

// A journal that can't be decrypted (corrupt, or encrypted with an older
// key) must be reported, not block login or the rest of the journal.
//
// The test inserts a journal with random ciphertext straight into MongoDB,
// as the user's most recently updated one, so it is also the first journal
// the password check at login tries.

let mongoClient: MongoClient;
let badJournalId: ObjectId | null = null;

test.beforeAll(async () => {
  if (!MONGO_URI) throw new Error("MONGO_URI is not defined");
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
});

test.afterAll(async () => {
  if (badJournalId) {
    await mongoClient
      .db()
      .collection("Journal")
      .deleteOne({ _id: badJournalId });
  }
  await mongoClient?.close();
});

// Signs in and enters the journal password in a new browser context. Its
// IndexedDB holds no key, so the password is checked against the server's
// journals. It doesn't reuse storageState.json: a password change in
// another spec leaves the session saved there with a stale salt.
async function newSignedInPage(browser: Browser) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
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
  await signIn(page, mongoClient);
  // Waits for the password modal to close, so it fails if the password
  // is rejected.
  await enterJournalPassword(page);
  return page;
}

async function insertUndecryptableJournal() {
  const db = mongoClient.db();
  const user = await db.collection("User").findOne({ email: TEST_USER_EMAIL });
  if (!user) throw new Error(`No user with email ${TEST_USER_EMAIL}`);

  const now = new Date();
  const { insertedId } = await db.collection("Journal").insertOne({
    authorId: user._id,
    ciphertext: new Binary(randomBytes(64)),
    iv: new Binary(randomBytes(12)),
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });
  return insertedId;
}

test("an undecryptable journal is reported instead of breaking login", async ({
  browser,
}) => {
  test.setTimeout(60 * 1000);

  // Sign in and write an entry that decrypts, so the key is shown to be right
  // and only the inserted journal fails.
  const page = await newSignedInPage(browser);
  await page.waitForSelector('[data-test="editor"]');
  await page.waitForSelector('[data-test="network-succeeded"]');
  const text = `decryptable entry ${Date.now()}`;
  await typeInEditor(page, text);
  await page.waitForSelector('[data-test="network-pending"]');
  await page.waitForSelector('[data-test="network-succeeded"]');

  badJournalId = await insertUndecryptableJournal();
  const original = await mongoClient
    .db()
    .collection("Journal")
    .findOne({ _id: badJournalId });

  await page.context().close();

  // Log in again: the inserted journal is now the newest, so it is the first
  // one the password check tries.
  const freshPage = await newSignedInPage(browser);

  // The failure is reported in a notice the user can dismiss...
  const notice = freshPage.locator('[data-test="UndecryptableJournals"]');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("1 entry");
  await notice.getByRole("button", { name: "OK" }).click();
  await expect(notice).toBeHidden();

  // ...the list marks the bad entry and still shows the good one...
  await freshPage.goto("/journal");
  const entries = freshPage.locator('[data-test="JournalList-entry"]');
  await expect(
    entries.filter({ hasText: "Unable to decrypt this entry" })
  ).toHaveCount(1);
  await expect(entries.filter({ hasText: text })).toHaveCount(1);

  // ...and the editor opens the bad entry read-only.
  await freshPage.goto(`/journal/${badJournalId.toString()}`);
  await expect(
    freshPage.locator('[data-test="editor-decryption-error"]')
  ).toBeVisible();
  const editor = freshPage.locator('[data-test="editor"] .ql-editor');
  await expect(editor).toHaveAttribute("contenteditable", "false");

  // Trying to type must not autosave over the original ciphertext.
  await editor.click({ force: true });
  await freshPage.keyboard.type("should not be saved");
  await freshPage.waitForTimeout(2000);
  const after = await mongoClient
    .db()
    .collection("Journal")
    .findOne({ _id: badJournalId });
  expect(after?.ciphertext.toString("hex")).toBe(
    original?.ciphertext.toString("hex")
  );
  expect(after?.updatedAt).toEqual(original?.updatedAt);

  await freshPage.context().close();
});
