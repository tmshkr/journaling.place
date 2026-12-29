import { Page } from "@playwright/test";

const styles = {
  usual: "",
  // Every element, because buttons don't take it over from what they're in.
  wide: "* { letter-spacing: 0.1em !important }",
  // Twice the usual size. Browsers can enlarge only the text.
  large: "button, a { font-size: 30px !important }",
};

/**
 * Makes the page's text take more room, or puts it back. The app's controls use
 * the device's own font, and some are much wider than the one that the tests
 * happen to run with. `wide` spaces out the letters, and `large` enlarges the
 * names of buttons and links.
 */
export async function setText(page: Page, name: keyof typeof styles) {
  await page.evaluate((css) => {
    document.getElementById("test-text")?.remove();
    const style = document.createElement("style");
    style.id = "test-text";
    style.textContent = css;
    document.head.append(style);
  }, styles[name]);
}
