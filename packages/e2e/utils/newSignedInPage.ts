import { test, Browser } from "@playwright/test";
import { MongoClient } from "mongodb";
import { enterJournalPassword } from "./enterJournalPassword";
import { signIn } from "./signIn";
const { CF_SKIP_TOKEN } = process.env;

// Signs in and enters the journal password in a new browser context. Its
// IndexedDB holds no key, so the password is checked against the server's
// journals. It doesn't reuse storageState.json: a password change in
// another spec leaves the session saved there with a stale salt.
export async function newSignedInPage(
  browser: Browser,
  mongoClient: MongoClient,
) {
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
