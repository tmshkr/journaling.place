import { expect, test } from "vitest";
import { highlight } from "./highlight";

const matches = (text: string, search: string) =>
  highlight(text, search)
    .filter((part) => part.isMatch)
    .map((part) => part.text);

test("matches any case and keeps the original text", () => {
  expect(matches("Calm, calming", "calm")).toEqual(["Calm", "calm"]);
});

test("treats the search as text, not as a pattern", () => {
  expect(matches("a (b) c", "(b")).toEqual(["(b"]);
  expect(matches("abc", ".")).toEqual([]);
});

test("matches nothing without a search", () => {
  expect(matches("abc", "")).toEqual([]);
});

test("keeps all of the text, in order", () => {
  const parts = highlight("<b>calm</b>", "calm");
  expect(parts.map((part) => part.text).join("")).toBe("<b>calm</b>");
});
