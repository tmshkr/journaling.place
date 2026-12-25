import { env } from "@repo/env";
import { test, expect, Page } from "@playwright/test";
import { MongoClient } from "mongodb";
import { newSignedInPage } from "../utils/newSignedInPage";
import { newSignedOutContext } from "../utils/newSignedOutContext";

let mongoClient: MongoClient;
test.beforeAll(async () => {
  mongoClient = await new MongoClient(env.MONGO_URI).connect();
});
test.afterAll(() => mongoClient?.close());

const isDark = (page: Page) =>
  page.evaluate(() => document.documentElement.classList.contains("dark"));

test("follows the system by default, including while open", async ({
  browser,
}) => {
  const context = await newSignedOutContext(browser);
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/signin");
  expect(await isDark(page)).toBe(false);

  // The page follows changes once it's interactive.
  await expect(page.getByLabel("Email")).toBeEnabled();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => isDark(page)).toBe(true);
  await context.close();
});

test("a saved choice beats the system and survives a reload", async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, mongoClient);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings");
  await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
  expect(await isDark(page)).toBe(true);

  await page.getByRole("radio", { name: "Light" }).check();
  await expect.poll(() => isDark(page)).toBe(false);

  await page.reload();
  await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();
  expect(await isDark(page)).toBe(false);

  // A change of the system's theme doesn't undo the choice.
  await page.emulateMedia({ colorScheme: "light" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForTimeout(300);
  expect(await isDark(page)).toBe(false);
  await page.context().close();
});

test("works when localStorage can't be read", async ({ browser }) => {
  const context = await newSignedOutContext(browser);
  const page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/signin");
  await expect(page.getByLabel("Email")).toBeEnabled();
  expect(await isDark(page)).toBe(true);
  await context.close();
});
