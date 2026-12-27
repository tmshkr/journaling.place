import { env } from "@repo/env";
import { test, expect, Page } from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import { newSignedInPage } from "../utils/newSignedInPage";
const { MONGO_URI, TEST_USER_EMAIL } = env;

const PAGE_SIZE = 25;
const COUNT = 30;

let mongoClient: MongoClient;
// From the least to the most recently updated. They were created in the
// opposite order, so the two sort orders can be told apart.
let ids: string[] = [];

// Adds entries of the test user to the trash, which no other test looks at.
// They have no ciphertext and are old, so they don't affect the password check.
test.beforeAll(async () => {
  mongoClient = await new MongoClient(MONGO_URI).connect();
  const db = mongoClient.db();
  const user = await db.collection("User").findOne({ email: TEST_USER_EMAIL });
  if (!user) throw new Error(`No user with email ${TEST_USER_EMAIL}`);

  const day = (n: number) => new Date(Date.UTC(2020, 0, n));
  const { insertedIds } = await db.collection("Journal").insertMany(
    Array.from({ length: COUNT }, (_, i) => ({
      authorId: user._id,
      status: "TRASHED",
      createdAt: day(COUNT - i),
      updatedAt: day(100 + i),
    })),
  );
  ids = Object.values(insertedIds).map(String);
});

// Deletes only the entries added above.
test.afterAll(async () => {
  await mongoClient
    ?.db()
    .collection("Journal")
    .deleteMany({ _id: { $in: ids.map((id) => new ObjectId(id)) } });
  await mongoClient?.close();
});

async function expectRows(page: Page, expected: string[]) {
  await expect
    .poll(() =>
      page
        .locator('[data-test="JournalList-entry"]')
        .evaluateAll((links) =>
          links.map((link) => link.getAttribute("href")!.split("/").pop()),
        ),
    )
    .toEqual(expected);
}

test("the grid sorts and pages entries, and keeps its place", async ({
  browser,
}) => {
  test.setTimeout(60 * 1000);
  const page = await newSignedInPage(browser, mongoClient);
  const oldestFirst = ids;
  const newestFirst = [...ids].reverse();
  const header = (name: string) => page.getByRole("columnheader", { name });
  const next = page.getByRole("button", { name: "Next" });

  // Most recently updated first, by default.
  await page.goto("/trash");
  await expectRows(page, newestFirst.slice(0, PAGE_SIZE));
  await expect(header("Updated")).toHaveAttribute("aria-sort", "descending");
  await expect(page.getByRole("status")).toHaveText("1–25 of 30");

  await next.click();
  await expectRows(page, newestFirst.slice(PAGE_SIZE));
  await expect(next).toBeDisabled();
  await expect(page).toHaveURL(/\/trash\?page=2$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  // A new sort order starts from the first page.
  await header("Created").getByRole("button").click();
  await expectRows(page, oldestFirst.slice(0, PAGE_SIZE));
  await expect(header("Created")).toHaveAttribute("aria-sort", "descending");
  await expect(header("Updated")).not.toHaveAttribute("aria-sort", /.*/);
  await expect(page).toHaveURL(/\/trash\?sort=-created$/);

  await header("Created").getByRole("button").click();
  await expectRows(page, newestFirst.slice(0, PAGE_SIZE));
  await expect(page).toHaveURL(/\/trash\?sort=created$/);

  // Going back from an entry, a sync and a reload keep the place.
  await next.click();
  await expect(page).toHaveURL(/\/trash\?sort=created&page=2$/);
  await page.locator('[data-test="JournalList-entry"]').first().click();
  await page.waitForURL("**/journal/*");
  await page.goBack();
  await expectRows(page, newestFirst.slice(PAGE_SIZE));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(1000);
  await expectRows(page, newestFirst.slice(PAGE_SIZE));
  await page.reload();
  await expectRows(page, newestFirst.slice(PAGE_SIZE));

  // The sidebar link has no query, so it goes back to the defaults.
  await page.getByRole("link", { name: "Trash" }).first().click();
  await expect(page).toHaveURL(/\/trash$/);
  await expectRows(page, newestFirst.slice(0, PAGE_SIZE));
  await expect(header("Updated")).toHaveAttribute("aria-sort", "descending");

  // A page past the end shows the last one, and bad values are ignored.
  await page.goto("/trash?page=99");
  await expectRows(page, newestFirst.slice(PAGE_SIZE));
  await expect(page).toHaveURL(/\/trash\?page=2$/);
  await page.goto("/trash?sort=ciphertext&page=-1");
  await expectRows(page, newestFirst.slice(0, PAGE_SIZE));

  await page.context().close();
});
