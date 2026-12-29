import { Page } from "@playwright/test";

/**
 * Spaces out the letters of the page, or puts them back. The app's controls use
 * the device's own font, and some are much wider than the one that the tests
 * happen to run with.
 */
export async function setWideText(page: Page, isWide: boolean) {
  await page.evaluate((isWide) => {
    document.getElementById("wide-text")?.remove();
    if (!isWide) return;
    const style = document.createElement("style");
    style.id = "wide-text";
    // Every element, because buttons don't take it over from what they're in.
    style.textContent = "* { letter-spacing: 0.1em !important }";
    document.head.append(style);
  }, isWide);
}
