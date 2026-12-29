import { env } from "@repo/env";
import { test, expect } from "@playwright/test";
import { MongoClient } from "mongodb";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { newSignedInPage } from "../utils/newSignedInPage";
import { typeInEditor } from "../utils/typeInEditor";

let mongoClient: MongoClient;
test.beforeAll(async () => {
  mongoClient = await new MongoClient(env.MONGO_URI).connect();
});
test.afterAll(() => mongoClient?.close());

test("search shows entries as text and marks the matches", async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, mongoClient);
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));

  await page.goto("/new");
  // The first sync, then the save.
  await page.waitForSelector('[data-test="network-pending"]');
  await page.waitForSelector('[data-test="network-succeeded"]');
  await typeInEditor(page, "calm (<b>today</b>)");
  await page.waitForSelector('[data-test="network-pending"]');
  await page.waitForSelector('[data-test="network-succeeded"]');
  await page.goto("/journal");
  await page.waitForSelector('[data-test="JournalList-entry"]');

  // An unfinished bracket isn't a valid regular expression.
  await page.getByLabel("Search").fill("calm (");
  const result = page
    .locator('[data-test="search-results"]')
    .getByRole("link")
    .filter({ hasText: "calm (<b>today</b>)" })
    .first();
  await expect(result).toBeVisible();
  await expect(result.locator("mark")).toHaveText("calm (");
  await expect(result.locator("b")).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.context().close();
});

test("what is searched for isn't sent anywhere when Enter is pressed", async ({
  page,
}) => {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  await page.goto("/journal");
  await enterJournalPassword(page);

  const search = page.getByLabel("Search");
  await search.fill("zebra");
  await search.press("Enter");
  // Submitting the form would load the page again.
  await page.waitForTimeout(1000);
  await expect(search).toHaveValue("zebra");
  expect(page.url()).not.toContain("zebra");
  expect(urls.filter((url) => url.includes("zebra"))).toEqual([]);
});
