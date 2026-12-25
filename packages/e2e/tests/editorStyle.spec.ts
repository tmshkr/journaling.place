import { env } from "@repo/env";
import { test, expect } from "@playwright/test";
import { MongoClient } from "mongodb";
import { newSignedInPage } from "../utils/newSignedInPage";
import { typeInEditor } from "../utils/typeInEditor";

const LINE = 32;

let mongoClient: MongoClient;
test.beforeAll(async () => {
  mongoClient = await new MongoClient(env.MONGO_URI).connect();
});
test.afterAll(() => mongoClient?.close());

test("lines stay evenly spaced whatever is in them", async ({ browser }) => {
  const page = await newSignedInPage(browser, mongoClient);
  await page.goto("/new");
  await page.waitForSelector('[data-test="network-succeeded"]');
  const editor = page.locator('[data-test="editor"] .ql-editor');

  await typeInEditor(page, "A plain line with `code` in it");
  await page.keyboard.press("Enter");
  await page.keyboard.type("# Heading");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- item");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("> quote");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("code");
  await page.locator("button.ql-code-block").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.locator("button.ql-code-block").click();
  await page.keyboard.type("The last line");

  for (const block of ["h1", "li", "blockquote", ".ql-code-block-container"]) {
    await expect(editor.locator(block)).toHaveCount(1);
  }
  await expect(editor.locator("> *").last()).toHaveText("The last line");

  // Positions, not heights, so that margins count too.
  const tops = await editor
    .locator("> *")
    .evaluateAll((blocks) =>
      blocks.map((block) => block.getBoundingClientRect().top),
    );
  for (const top of tops) {
    const lines = (top - tops[0]) / LINE;
    expect(Math.abs(lines - Math.round(lines)) * LINE).toBeLessThan(0.1);
  }

  // The popup for a link uses the same colour as links in the entry.
  const pen = await page.evaluate(() => {
    const sample = document.createElement("span");
    sample.style.color = "var(--pen)";
    document.body.append(sample);
    return getComputedStyle(sample).color;
  });
  await expect(page.locator(".ql-tooltip a.ql-action")).toHaveCSS("color", pen);
  await page.context().close();
});

test("the phone menu closes when you follow a link in it", async ({
  browser,
}) => {
  const page = await newSignedInPage(browser, mongoClient);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/journal");
  await page.getByRole("button", { name: "Open sidebar" }).click();
  const menu = page.getByRole("dialog");
  await menu.getByRole("link", { name: "journaling.place" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  // Its root has no size, so it always counts as hidden.
  await expect(menu).toHaveCount(0);
  await page.context().close();
});
