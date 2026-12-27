import { test, expect } from "@playwright/test";
import { newSignedOutContext } from "../utils/newSignedOutContext";

test("the signed-out home page shows a sample entry and a centred sign-in button", async ({
  browser,
}) => {
  const context = await newSignedOutContext(browser);
  const page = await context.newPage();
  await page.goto("/");

  // The whole text is there at once, in a picture of the editor.
  await expect(page.getByText("Want to start journaling")).toBeVisible();
  await expect(page.getByText("Sign in now to get started!")).toBeVisible({
    timeout: 1000,
  });
  await expect(page.locator(".ql-editor, [contenteditable]")).toHaveCount(0);

  const signIn = page.locator('[data-test="sign-in-button"]');
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const button = (await signIn.boundingBox())!;
    const main = (await page.locator("main").boundingBox())!;
    const centre = ({ x, width }: { x: number; width: number }) =>
      x + width / 2;
    expect(Math.abs(centre(button) - centre(main))).toBeLessThan(1);
  }

  await signIn.click();
  await page.waitForURL("**/signin?callbackURL=*");
  await context.close();
});
