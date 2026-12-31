import { Page, test } from "@playwright/test";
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

  let retryAfter = await submitEmail(page, TEST_USER_EMAIL);
  if (retryAfter) {
    allowMoreTime(retryAfter);
    await page.waitForTimeout(retryAfter);
    retryAfter = await submitEmail(page, TEST_USER_EMAIL);
    if (retryAfter) throw new Error("The server still refuses to send a link");
  }

  // The link is written while the request is handled, so it may not be
  // there the moment the click returns.
  for (let attempt = 0; attempt < 20; attempt++) {
    const link = await database.takeSignInLink(TEST_USER_EMAIL);
    if (link) return link;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`No magic link found for ${TEST_USER_EMAIL}`);
}

/**
 * Submits the sign-in form. The server only sends a few links a minute to one
 * address, which is the runner's on a deployed site, whatever a test pretends.
 *
 * @returns How long to wait before trying again, in ms, or 0 if a link was sent.
 */
async function submitEmail(page: Page, email: string): Promise<number> {
  await page.goto("/signin");
  await page.getByLabel("Email").fill(email);
  const [response] = await Promise.all([
    page.waitForResponse("**/api/auth/sign-in/magic-link"),
    page.locator("[type=submit]").click(),
  ]);
  if (response.status() !== 429) return 0;
  const seconds = Number(response.headers()["x-retry-after"]) || 60;
  return (seconds + 1) * 1000;
}

/** Keeps a wait from counting towards the test's time limit. */
function allowMoreTime(ms: number) {
  let info;
  try {
    info = test.info();
  } catch {
    return; // The global setup isn't a test, and has no limit.
  }
  info.setTimeout(info.timeout + ms);
}
