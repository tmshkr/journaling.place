import { env } from "@repo/env";
import { test, Browser } from "@playwright/test";
import { enterJournalPassword } from "./enterJournalPassword";
const { CF_SKIP_TOKEN } = env;

/**
 * Opens a device with nothing stored on it yet, and enters the journal
 * password. It uses the saved session instead of signing in, because only a few
 * sign-in links a minute are sent.
 */
export async function newDevice(browser: Browser) {
  const context = await browser.newContext({
    storageState: "storageState.json",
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
  await page.goto("/");
  await enterJournalPassword(page);
  return page;
}
