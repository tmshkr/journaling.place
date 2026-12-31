import { Page } from "@playwright/test";

/**
 * Resolves once the page has had an answer over a connection to the API that
 * it opens from now on. Call it before a page that syncs goes offline, and wait
 * for it after that: with nothing to sync, the status icon doesn't tell when
 * the page is connected again.
 */
export function nextReply(page: Page) {
  return new Promise<void>((resolve) =>
    page.on("websocket", (socket) =>
      socket.once("framereceived", () => resolve())
    )
  );
}
