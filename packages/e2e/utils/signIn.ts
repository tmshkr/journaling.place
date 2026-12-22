import { Page } from "@playwright/test";
import { MongoClient } from "mongodb";

/**
 * Signs the test user in with a magic link. Outside production,
 * sendVerificationRequest writes the link for TEST_USER_EMAIL to the
 * `testing` collection instead of emailing it.
 */
export async function signIn(page: Page, mongoClient: MongoClient) {
  const { TEST_USER_EMAIL } = process.env;
  if (!TEST_USER_EMAIL) throw new Error("TEST_USER_EMAIL is not defined");

  await page.goto("/api/auth/signin");
  await page
    .locator("[id=input-email-for-email-provider]")
    .fill(TEST_USER_EMAIL);
  await page.locator("[type=submit]").click();

  // The link is written while the request is handled, so it may not be
  // there the moment the click returns.
  for (let attempt = 0; attempt < 20; attempt++) {
    const doc = await mongoClient
      .db()
      .collection("testing")
      .findOneAndDelete({ _id: TEST_USER_EMAIL as any });
    if (doc) {
      await page.goto(doc.url);
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No magic link found for ${TEST_USER_EMAIL}`);
}
