import { BrowserContext, Page } from "@playwright/test";

/**
 * Lets a test cut off the sync while the site itself can be reached, as when a
 * proxy refuses WebSockets. Call it before the context's pages are opened.
 */
export async function makeSyncBlockable(context: BrowserContext) {
  await context.addInitScript(() => {
    const isBlocked = () => localStorage.getItem("test-block-sync") !== null;
    const sockets = new Set<WebSocket>();
    const OriginalWebSocket = window.WebSocket;
    window.WebSocket = class extends OriginalWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        // Nothing listens there, so connecting fails.
        super(isBlocked() ? "ws://localhost:59999" : url, protocols);
        sockets.add(this);
      }
    };
    const closeIfBlocked = () => {
      if (isBlocked()) sockets.forEach((socket) => socket.close());
    };
    window.addEventListener("test-block-sync", closeIfBlocked);
    window.addEventListener("storage", closeIfBlocked);
  });
}

/** Cuts off the sync in every tab of the page's context. */
export const blockSync = (page: Page) =>
  page.evaluate(() => {
    localStorage.setItem("test-block-sync", "true");
    window.dispatchEvent(new Event("test-block-sync"));
  });

/** Lets the tabs sync again, which this one does at once. */
export const unblockSync = (page: Page) =>
  page.evaluate(() => {
    localStorage.removeItem("test-block-sync");
    window.dispatchEvent(new Event("online"));
  });
