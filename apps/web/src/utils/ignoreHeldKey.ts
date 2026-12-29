import type { KeyboardEvent } from "react";

/**
 * For a button's `onKeyDown`: a key that is still held from the button before
 * doesn't press this one.
 */
export function ignoreHeldKey(event: KeyboardEvent) {
  if (event.repeat) event.preventDefault();
}
