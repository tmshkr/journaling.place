import { Page } from "@playwright/test";
import { env } from "@repo/env";
import { MongoClient } from "mongodb";

/** Signs the test user in with a magic link. */
export async function signIn(page: Page, mongoClient: MongoClient) {
  await page.goto(await requestMagicLink(page, mongoClient));
}

/**
 * Asks for a magic link on the sign-in page and returns it. The app's
 * sendMagicLink writes the link for TEST_USER_EMAIL to the `testing`
 * collection instead of emailing it.
 */
export async function requestMagicLink(
  page: Page,
  mongoClient: MongoClient
): Promise<string> {
  const { TEST_USER_EMAIL } = env;
  if (!TEST_USER_EMAIL) throw new Error("TEST_USER_EMAIL is not defined");

  const links = mongoClient.db().collection("testing");
  // An interrupted run can leave a link behind, which would be read below
  // before the new one is written.
  await links.deleteOne({ _id: TEST_USER_EMAIL as any });

  await page.goto("/signin");
  await page.getByLabel("Email").fill(TEST_USER_EMAIL);
  await page.locator("[type=submit]").click();

  // The link is written while the request is handled, so it may not be
  // there the moment the click returns.
  for (let attempt = 0; attempt < 20; attempt++) {
    const doc = await links.findOneAndDelete({ _id: TEST_USER_EMAIL as any });
    if (doc) return doc.url;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No magic link found for ${TEST_USER_EMAIL}`);
}
