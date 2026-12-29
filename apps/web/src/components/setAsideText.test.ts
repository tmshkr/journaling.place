import { expect, it } from "vitest";
import { setAsideText } from "./setAsideText";

const of = (...entryIds: string[]) =>
  setAsideText(entryIds.map((entryId) => ({ entryId })));

it("counts entries, and not their versions", () => {
  expect(of("a")).toBe("1 entry has another version");
  expect(of("a", "a")).toBe("1 entry has other versions");
  expect(of("a", "b")).toBe("2 entries have another version");
  expect(of("a", "a", "b")).toBe("2 entries have other versions");
});
