import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearLocalData, hasUnsyncedEntries, logout } from "./auth";

const mocks = vi.hoisted(() => ({
  cryptoStore: { clear: vi.fn(async () => {}) },
  journalStore: { clear: vi.fn(async () => {}) },
  stopAccount: vi.fn(async () => {}),
  countUnsynced: vi.fn(async () => 0),
  removeDatabase: vi.fn(async (userId: string) => {}),
  clearKey: vi.fn(),
  signOut: vi.fn(async () => {}),
}));
vi.mock("src/services/localForage", () => mocks);
vi.mock("src/services/unsaved", () => ({ forgetUnsaved: vi.fn() }));
vi.mock("src/services/crypto", () => ({ clearKey: mocks.clearKey }));
vi.mock("src/services/authClient", () => ({
  authClient: { signOut: mocks.signOut },
  getSessionUser: () => ({ id: "me" }),
}));
vi.mock("src/services/sync/account", () => ({
  stopAccount: mocks.stopAccount,
  countUnsynced: mocks.countUnsynced,
}));
vi.mock("src/services/sync/database", () => ({
  removeDatabase: mocks.removeDatabase,
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("window", { location: { assign: vi.fn() } });
});

describe("clearLocalData", () => {
  it("removes the keys and the entries", async () => {
    await clearLocalData();
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
    expect(mocks.clearKey).toHaveBeenCalled();
    expect(mocks.journalStore.clear).toHaveBeenCalled();
    expect(mocks.removeDatabase).toHaveBeenCalledWith("me");
  });

  it("can keep the entries, for those that aren't synced", async () => {
    await clearLocalData({ keepEntries: true });
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
    expect(mocks.removeDatabase).not.toHaveBeenCalled();
  });
});

describe("logout", () => {
  it("removes the keys and signs out even if the account can't be closed", async () => {
    mocks.stopAccount.mockRejectedValueOnce(new Error("Loading chunk failed"));
    await logout();
    expect(mocks.cryptoStore.clear).toHaveBeenCalled();
    expect(mocks.clearKey).toHaveBeenCalled();
    expect(mocks.signOut).toHaveBeenCalled();
    expect(window.location.assign).toHaveBeenCalledWith("/");
  });
});

it("counts entries as unsynced if it can't tell", async () => {
  expect(await hasUnsyncedEntries()).toBe(false);
  mocks.countUnsynced.mockResolvedValueOnce(2);
  expect(await hasUnsyncedEntries()).toBe(true);
  mocks.countUnsynced.mockRejectedValueOnce(new Error("not open"));
  expect(await hasUnsyncedEntries()).toBe(true);
});
