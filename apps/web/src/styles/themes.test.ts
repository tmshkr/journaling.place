import { fileURLToPath } from "node:url";
import { compile } from "sass";
import { expect, test } from "vitest";

type Theme = Record<string, string>;

const { css } = compile(
  fileURLToPath(new URL("./notebook.scss", import.meta.url)),
);
const light = readTheme(":root");
const dark = readTheme(".dark");

/** The variables the stylesheet sets in a selector's block. */
function readTheme(selector: string): Theme {
  const [, block] = css.match(new RegExp(`^${selector} \\{([^}]*)\\}`, "m"))!;
  const variables = block.matchAll(/--([\w-]+): ([^;]+);/g);
  return Object.fromEntries(
    Array.from(variables, ([, name, value]) => [name, value]),
  );
}

// https://www.w3.org/TR/WCAG21/#dfn-relative-luminance
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [darker, lighter] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (lighter + 0.05) / (darker + 0.05);
}

const pairs = [
  ["ink", "paper"],
  ["ink-muted", "paper"],
  ["pen", "paper"],
  ["error", "paper"],
  ["ink", "paper-shade"],
  ["ink-muted", "paper-shade"],
  ["error", "paper-shade"],
  ["ink", "highlight"],
  ["ink", "label"],
  ["ink-muted", "label"],
  ["error", "label"],
  ["cover-ink", "cover"],
  ["cover-muted", "cover"],
  ["button-ink", "button"],
];

test("both themes define the same tokens", () => {
  expect(Object.keys(light).length).toBeGreaterThan(0);
  expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
});

test.each([
  ...pairs.map(([text, background]) => ["light", text, background]),
  ...pairs.map(([text, background]) => ["dark", text, background]),
])("%s: %s on %s is readable", (name, text, background) => {
  const theme = name === "light" ? light : dark;
  expect(contrast(theme[text], theme[background])).toBeGreaterThanOrEqual(4.5);
});
