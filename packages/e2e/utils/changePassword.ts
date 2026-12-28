import { Page } from "@playwright/test";

/**
 * Submits a password change on the settings page, which has to be open. The new
 * password is the old one, so that the other tests can go on using it, but it
 * gets a new salt and so a new key.
 */
export async function submitPasswordChange(page: Page) {
  await page.fill('[data-test="current-password"]', "testpassword");
  await page.fill('[data-test="new-password"]', "testpassword");
  await page.fill('[data-test="confirm-password"]', "testpassword");
  await page.click('[data-test="update-password"]');
}

/** Changes the password on the settings page, and waits until that is done. */
export async function changePassword(page: Page) {
  // Or the one about an earlier change would be taken for this one's.
  const dismiss = page
    .locator('[data-test="dismiss-password-change"]')
    .first();
  if (await dismiss.isVisible()) await dismiss.click();
  await submitPasswordChange(page);
  await page.waitForSelector('[data-test="update-password-success"]');
}
