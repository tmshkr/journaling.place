import { Page } from "@playwright/test";
import { env } from "@repo/env";

/**
 * Asks for a magic link on the sign-in page and returns it from the email, for
 * an account that isn't the test user's. Only the Docker test stack has the
 * Mailpit that this reads (MAILPIT_URL).
 *
 * @param email The account's address.
 */
export async function requestMailedLink(page: Page, email: string) {
  const get = async (path: string) =>
    (await fetch(new URL(path, env.MAILPIT_URL))).json();
  const query = encodeURIComponent(`to:${email}`);
  // The newest first.
  const findMessages = async () =>
    (await get(`/api/v1/search?query=${query}`)).messages;
  const { length: earlier } = await findMessages();

  await page.goto("/signin");
  await page.getByLabel("Email").fill(email);
  await page.locator("[type=submit]").click();
  await page.locator('[data-test="sign-in-sent"]').waitFor();

  for (let attempt = 0; attempt < 40; attempt++) {
    const messages = await findMessages();
    if (messages.length > earlier) {
      const { Text } = await get(`/api/v1/message/${messages[0].ID}`);
      const link = Text.match(/https?:\/\/\S*magic-link\S*/)?.[0];
      if (!link) throw new Error("The email has no sign-in link");
      return link as string;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`No email found for ${email}`);
}
