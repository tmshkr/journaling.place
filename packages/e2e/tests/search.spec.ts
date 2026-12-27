import { env } from "@repo/env";
import { test, expect } from "@playwright/test";
import { MongoClient } from "mongodb";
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
