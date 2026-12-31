import { test, expect } from "@playwright/test";
import { newDevice } from "../utils/newDevice";

test("a dialog that opens while another one fades out isn't empty", async ({
  browser,
}) => {
  test.setTimeout(30 * 1000);
  const page = await newDevice(browser);
  await page.goto("/journal");
  await page.getByRole("button", { name: "Create New Entry" }).click();
  const choice = page.getByRole("button", { name: "No Prompt" });
  await expect(choice).toBeVisible();

  // The panel and what dims the page take 200 ms each to fade. Usually they end
  // together, but the other dialog can open just when only the panel is gone.
  await page.addStyleTag({
    content: "[role=dialog] .sheet { transition-duration: 50ms !important }",
  });
  for (const time of [20, 80, 120, 160, 400]) {
    // Let it open completely, as closing it before that is another case.
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await page.evaluate(async (time) => {
      await new Promise((resolve) => setTimeout(resolve, time));
      // Before the dialog is gone, it covers the button for a mouse.
      document
        .querySelector<HTMLElement>('[aria-label="Create New Entry"]')!
        .click();
    }, time);
    await expect(choice, `opened again after ${time} ms`).toBeVisible();
    // It has the focus, too, and closes.
    await expect(page.getByRole("dialog").locator(":focus")).toHaveCount(1);
  }

  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.context().close();
});
