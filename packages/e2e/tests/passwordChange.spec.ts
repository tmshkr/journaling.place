import { test, expect, Page } from "@playwright/test";
import { MongoClient } from "mongodb";
import { newSignedInPage } from "../utils/newSignedInPage";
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

async function findJournals() {
  const db = mongoClient.db();
  const user = await db.collection("User").findOne({ email: TEST_USER_EMAIL });
  return { journals: db.collection("Journal"), authorId: user?._id };
}

// Holds back the page's first sync until a password change resets the local
// copy of the entries, then lets it finish in the middle of that reset.
async function finishFirstSyncDuringReset(page: Page) {
  await page.addInitScript(() => {
    let release: (() => void) | null = null;
    let isHeld = false;

    const addEventListener = WebSocket.prototype.addEventListener;
    WebSocket.prototype.addEventListener = function (type, listener, options) {
      const holdFirstSync = (event) => {
        if (!isHeld && String(event.data).includes('"journals"')) {
          isHeld = true;
          release = () => (listener as EventListener)(event);
          document.documentElement.dataset.syncHeld = "true";
        } else {
          (listener as EventListener)(event);
        }
      };
      const isReply = type === "message" && typeof listener === "function";
      addEventListener.call(
        this,
        type,
        isReply ? holdFirstSync : listener,
        options
      );
    };

    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = put.call(this, value, key);
      if (key === "ts" && value === 0) {
        release?.();
        release = null;
      }
      return request;
    };
  });
}

// Entries that aren't re-encrypted with the new key can never be read again.
test("changing the password during a sync keeps every entry readable", async ({
  browser,
}) => {
  test.setTimeout(45 * 1000);
  const page = await newSignedInPage(browser, mongoClient);
  await page.goto("/new");
  await page.waitForSelector('[data-test="network-succeeded"]');

  const { journals, authorId } = await findJournals();
  const before = await journals.countDocuments({ authorId });
  const text = `written before the password change ${Date.now()}`;
  await typeInEditor(page, text);
  await expect
    .poll(() => journals.countDocuments({ authorId }))
    .toBe(before + 1);
  await page.waitForTimeout(2000);
  // An older entry, so a sync that only asks for recent changes skips it.
  await journals.updateMany(
    { authorId },
    { $set: { updatedAt: new Date(Date.now() - 60 * 60 * 1000) } }
  );

  await finishFirstSyncDuringReset(page);
  await page.goto("/settings");
  await page.waitForSelector("html[data-sync-held]");
  await page.fill('[data-test="current-password"]', "testpassword");
  await page.fill('[data-test="new-password"]', "testpassword");
  await page.fill('[data-test="confirm-password"]', "testpassword");
  await page.click('[data-test="update-password"]');
  await page.waitForSelector('[data-test="update-password-success"]');
  await page.context().close();

  const freshPage = await newSignedInPage(browser, mongoClient);
  await freshPage.goto("/journal");
  const entries = freshPage.locator('[data-test="JournalList-entry"]');
  await expect(entries.filter({ hasText: text })).toHaveCount(1);
  await expect(
    entries.filter({ hasText: "Unable to decrypt this entry" })
  ).toHaveCount(0);
  await freshPage.context().close();
});
