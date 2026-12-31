import { afterEach, expect, it, vi } from "vitest";
import { createId } from "./ids.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("makes ids of 24 lowercase hex characters, each a new one", () => {
  const ids = Array.from({ length: 1000 }, createId);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{24}$/);
  expect(new Set(ids).size).toBe(ids.length);
});

// As MongoDB's, which existing rows have, so that ids sort by age.
it("starts with the time in seconds", () => {
  vi.useFakeTimers({ now: new Date("2026-01-02T03:04:05.678Z") });
  expect(createId().slice(0, 8)).toBe("695735a5");
});
