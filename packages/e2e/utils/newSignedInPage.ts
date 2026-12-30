import { Browser } from "@playwright/test";
import { Database } from "./database";
import { enterJournalPassword } from "./enterJournalPassword";
import { newSignedOutContext } from "./newSignedOutContext";
import { signIn } from "./signIn";

// Signs in and enters the journal password in a new browser context. Its
// IndexedDB holds no key, so the password is checked against the server's
// journals. It has a session of its own, so a test can sign out without
// ending the one saved in storageState.json.
export async function newSignedInPage(
  browser: Browser,
  database: Database,
) {
  const context = await newSignedOutContext(browser);
  const page = await context.newPage();
  await signIn(page, database);
  // Waits for the password modal to close, so it fails if the password
  // is rejected.
  await enterJournalPassword(page);
  return page;
}
