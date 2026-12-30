import { Page } from "@playwright/test";
import { env } from "@repo/env";
import { Database } from "./database";

/** Signs the test user in with a magic link. */
export async function signIn(page: Page, database: Database) {
  await page.goto(await requestMagicLink(page, database));
}

/**
 * Asks for a magic link on the sign-in page and returns it. The app's
 * sendMagicLink writes the link for TEST_USER_EMAIL to the `TestSignInLink`
 * table instead of emailing it.
 */
export async function requestMagicLink(
  page: Page,
  database: Database
): Promise<string> {
  const { TEST_USER_EMAIL } = env;
  if (!TEST_USER_EMAIL) throw new Error("TEST_USER_EMAIL is not defined");

  // An interrupted run can leave a link behind, which would be read below
  // before the new one is written.
  await database.takeSignInLink(TEST_USER_EMAIL);

  await page.goto("/signin");
  await page.getByLabel("Email").fill(TEST_USER_EMAIL);
  await page.locator("[type=submit]").click();

  // The link is written while the request is handled, so it may not be
  // there the moment the click returns.
  for (let attempt = 0; attempt < 20; attempt++) {
    const link = await database.takeSignInLink(TEST_USER_EMAIL);
    if (link) return link;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No magic link found for ${TEST_USER_EMAIL}`);
}
