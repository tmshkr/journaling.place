import { expect, it } from "vitest";
import { skippingText } from "./skippingText";

it("says what is shown after skipping, also for entries that never synced", () => {
  expect(skippingText({ count: 1, neverSynced: 0 })).toBe(
    "If you skip this, it stays on this device, encrypted, and the synced version is shown instead."
  );
  expect(skippingText({ count: 2, neverSynced: 0 })).toBe(
    "If you skip this, they stay on this device, encrypted, and the synced versions are shown instead."
  );
  expect(skippingText({ count: 1, neverSynced: 1 })).toBe(
    "If you skip this, it stays on this device, encrypted, but isn't in your journal any more, because it was never synced."
  );
  expect(skippingText({ count: 2, neverSynced: 2 })).toBe(
    "If you skip this, they stay on this device, encrypted, but aren't in your journal any more, because they were never synced."
  );
  expect(skippingText({ count: 3, neverSynced: 1 })).toBe(
    "If you skip this, they stay on this device, encrypted, and the synced versions are shown instead. 1 of them was never synced, and isn't in your journal any more."
  );
  expect(skippingText({ count: 5, neverSynced: 2 })).toBe(
    "If you skip this, they stay on this device, encrypted, and the synced versions are shown instead. 2 of them were never synced, and aren't in your journal any more."
  );
});
