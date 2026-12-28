import { expect, it } from "vitest";
import reducer, {
  NetworkStatus,
  selectNetworkStatus,
  setNetworkStatus,
  setSaveFailed,
} from "./network";

it("shows a failure while something isn't even saved on the device", () => {
  const status = (...actions) =>
    selectNetworkStatus({
      network: actions.reduce(reducer, undefined),
    } as any);
  const synced = setNetworkStatus(NetworkStatus.succeeded);

  expect(status(synced)).toBe("succeeded");
  expect(status(synced, setSaveFailed(true))).toBe("failed");
  // Also if the entries that are saved get synced meanwhile.
  expect(status(setSaveFailed(true), synced)).toBe("failed");
  expect(status(synced, setSaveFailed(true), setSaveFailed(false))).toBe(
    "succeeded"
  );
});
