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

for (const width of [1280, 390]) {
  test(`every line sits on the ruling at ${width}px`, async ({ browser }) => {
    const page = await newSignedInPage(browser, mongoClient);
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/new");
    const editor = page.locator('[data-test="editor"] .ql-editor');
    const press = (key: string) => page.keyboard.press(key);

    await typeInEditor(page, "A plain line with `code` in it");
    await press("Enter");
    await page.keyboard.type("# Heading");
    await press("Enter");
    await page.keyboard.type("## Smaller heading");
    await press("Enter");
    await page.keyboard.type("- item");
    await press("Enter");
    await press("Enter");
    await page.keyboard.type("> quote");
    await press("Enter");
    await press("Enter");
    await page.keyboard.type("code");
    await page.locator("button.ql-code-block").click();

    for (const block of [
      "h1",
      "h2",
      "li",
      "blockquote",
      ".ql-code-block-container",
    ]) {
      await expect(editor.locator(block)).toHaveCount(1);
    }

    // The model's questions are quotes with their own style.
    await editor
      .locator("blockquote")
      .evaluate((quote) => quote.setAttribute("data-author", "model"));

    const heights = await editor
      .locator("> *")
      .evaluateAll((blocks) =>
        blocks.map((block) => block.getBoundingClientRect().height),
      );
    expect(heights.length).toBeGreaterThanOrEqual(6);
    for (const height of heights) {
      expect(Math.abs(height - Math.round(height / LINE) * LINE)).toBeLessThan(
        0.1,
      );
    }
    await page.context().close();
  });
}
