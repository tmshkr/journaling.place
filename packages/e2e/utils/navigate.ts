import { Page } from "@playwright/test";

/** Goes to a page within the app, as a click on a link does. */
export const navigate = (page: Page, path: string) =>
  page.evaluate((path) => (window as any).next.router.push(path), path);
