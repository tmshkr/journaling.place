import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JournalDatabase } from "./database";
import {
  canStore,
  onReadyChange,
  setNotReady,
  setOpenFailed,
  setReady,
} from "./ready";

const mocks = vi.hoisted(() => ({ salt: null as string | null }));
vi.mock("src/services/keyring", () => ({ currentSalt: () => mocks.salt }));

const account = { userId: "me", db: {} as JournalDatabase };
beforeEach(() => {
  mocks.salt = "salt";
});
afterEach(setNotReady);

it("tells whether what is typed can be stored, and when that changes", () => {
  const seen: boolean[] = [];
  const stop = onReadyChange(() => seen.push(canStore()));
  expect(canStore()).toBe(false);
  setReady(account);
  setOpenFailed(new Error("The disk is full"));
  setReady(account);
  setNotReady();
  stop();
  setReady(account);
  expect(seen).toEqual([true, false, true, false]);
});

it("can't store anything without a key", () => {
  setReady(account);
  mocks.salt = null;
  expect(canStore()).toBe(false);
});
