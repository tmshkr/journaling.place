import { test, expect } from "@playwright/test";
import { MongoClient } from "mongodb";
import { enterJournalPassword } from "../utils/enterJournalPassword";
import { signIn } from "../utils/signIn";
import { typeInEditor } from "../utils/typeInEditor";
const { CF_SKIP_TOKEN, MONGO_URI } = process.env;

// Covers the steps up to the model download. The model itself is hundreds of
// megabytes and needs a GPU, so the test fakes one and never downloads it.

let mongoClient: MongoClient;

test.beforeAll(async () => {
  if (!MONGO_URI) throw new Error("MONGO_URI is not defined");
  mongoClient = new MongoClient(MONGO_URI);
  await mongoClient.connect();
});

test.afterAll(async () => {
  await mongoClient?.close();
});

test("a follow-up question asks before downloading the model", async ({
  browser,
  request,
}) => {
  test.setTimeout(60 * 1000);
  const info = await (await request.get("/api/info")).json();
  test.skip(!info.followUpQuestions, "FOLLOW_UP_QUESTIONS is off");

  // A new context, because a password change in another spec leaves the
  // session saved in storageState.json with a stale salt.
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
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "gpu", {
      value: { requestAdapter: async () => ({ features: new Set() }) },
    });
  });
  const modelRequests: string[] = [];
  context.on("request", (req) => {
    if (req.url().includes("huggingface.co")) modelRequests.push(req.url());
  });

  const page = await context.newPage();
  await signIn(page, mongoClient);
  await enterJournalPassword(page);
  await page.waitForSelector('[data-test="network-succeeded"]');

  const section = page.locator('[data-test="follow-up-question"]');
  const askButton = section.getByRole("button", {
    name: "Ask me a follow-up question",
  });

  // There is nothing to ask about yet.
  await askButton.click();
  await expect(section.getByRole("status")).toContainText("Write a little");

  await typeInEditor(page, "I finally asked my manager for a week off.");
  await askButton.click();
  await expect(section).toContainText("about 660 MB");
  await section.getByRole("button", { name: "Not now" }).click();
  await expect(askButton).toBeVisible();

  // The shortcut does the same as the button, without adding a line break,
  // even when pressed again.
  const editor = page.locator('[data-test="editor"] .ql-editor');
  const entryHtml = await editor.innerHTML();
  await editor.press("ControlOrMeta+Enter");
  await expect(section).toContainText("about 660 MB");
  await editor.press("ControlOrMeta+Enter");
  await expect(section).toContainText("about 660 MB");
  expect(await editor.innerHTML()).toBe(entryHtml);
  await section.getByRole("button", { name: "Not now" }).click();

  // The chosen model is remembered.
  const modelPicker = section.getByLabel("AI model");
  await modelPicker.selectOption("Llama 3.2 3B");
  await askButton.click();
  await expect(section).toContainText("about 1.7 GB");
  await page.reload();
  await expect(modelPicker).toHaveValue("Llama 3.2 3B");

  // Signs of danger get support information, never a model's question.
  await typeInEditor(page, " Everyone would be better off without me.");
  await askButton.click();
  await expect(section.locator('[data-test="support-message"]')).toContainText(
    "988",
  );
  await expect(section).not.toContainText("about 660 MB");
  expect(modelRequests).toEqual([]);

  await context.close();
});
