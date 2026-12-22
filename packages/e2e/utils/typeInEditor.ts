import { Page } from "@playwright/test";

/**
 * Types into the journal editor.
 *
 * The editor focuses itself only if the password modal is already closed
 * when it sets up, so after a reload it can be left unfocused and typed
 * keys go nowhere. Clicking it first makes sure they land in the editor.
 */
export async function typeInEditor(page: Page, text: string) {
  await page.locator('[data-test="editor"] .ql-editor').click();
  await page.keyboard.type(text);
}
