import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetSyncStatus, syncStatus, updateSyncStatus } from "./status";

const mocks = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));

const shown = () => mocks.dispatch.mock.lastCall?.[0].payload;

describe("syncStatus", () => {
  it.each([
    ["succeeded", { unsynced: 0, connected: true, failed: false }],
    ["succeeded", { unsynced: 0, connected: false, failed: true }],
    ["saved", { unsynced: 1, connected: false, failed: false }],
    // The error is about the lost connection.
    ["saved", { unsynced: 1, connected: false, failed: true }],
    ["failed", { unsynced: 1, connected: true, failed: true }],
    ["pending", { unsynced: 1, connected: true, failed: false }],
  ])("reports %s for %o", (status, state) => {
    expect(syncStatus(state)).toBe(status);
  });
});

describe("updateSyncStatus", () => {
  beforeEach(resetSyncStatus);

  it("shows that it's syncing until the first check is done", () => {
    updateSyncStatus({ unsynced: 0 });
    expect(shown()).toBe("pending");
    updateSyncStatus({ isChecking: false });
    expect(shown()).toBe("succeeded");
  });

  it("shows a refused entry as failed", () => {
    updateSyncStatus({ isChecking: false, unsynced: 1, refused: 1 });
    expect(shown()).toBe("failed");
  });

  it("starts over for another account", () => {
    updateSyncStatus({ isChecking: false, unsynced: 1, refused: 1 });
    resetSyncStatus();
    expect(shown()).toBe("idle");
    updateSyncStatus({ isChecking: false });
    expect(shown()).toBe("succeeded");
  });
});
