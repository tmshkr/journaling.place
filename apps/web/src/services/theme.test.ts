import { expect, test } from "vitest";
import { isDark, parseAppearance } from "./theme";

test.each([
  [null, "system"],
  ["", "system"],
  ["sepia", "system"],
  ["dark", "dark"],
  ["light", "light"],
])("parseAppearance(%s)", (saved, expected) => {
  expect(parseAppearance(saved)).toBe(expected);
});

test.each([
  ["system", true, true],
  ["system", false, false],
  ["light", true, false],
  ["dark", false, true],
] as const)("isDark(%s, %s)", (appearance, systemIsDark, expected) => {
  expect(isDark(appearance, systemIsDark)).toBe(expected);
});
