import { expect, it } from "vitest";
import { readOnlyContents } from "./readOnlyContents";

const contentsOf = (delta: unknown) => readOnlyContents(JSON.stringify(delta));

it("keeps an entry's text, formatting and pictures", () => {
  const ops = [
    { insert: "Title" },
    { insert: "\n", attributes: { header: 1 } },
    { insert: { image: "data:image/png;base64,AAAA" } },
    { insert: "bold\n", attributes: { bold: true } },
  ];
  expect(contentsOf({ ops })).toEqual({ ops, isEmpty: false });
  expect(contentsOf(ops)).toEqual({ ops, isEmpty: false });
});

it("leaves out what would load another page", () => {
  const ops = [
    { insert: "a" },
    { insert: { video: "https://example.com/tracker" } },
    { insert: { formula: "x" } },
    { insert: "b\n" },
  ];
  expect(JSON.stringify(contentsOf({ ops }).ops)).toBe(
    JSON.stringify([
      { insert: "a" },
      { insert: "[…]" },
      { insert: "[…]" },
      { insert: "b\n" },
    ])
  );
});

it("shows a text that isn't a Delta as it is", () => {
  for (const text of ["plain <b>text</b>", "123", "null", '{"a":1}']) {
    expect(readOnlyContents(text)).toEqual({
      ops: [{ insert: text }],
      isEmpty: false,
    });
  }
});

it("knows when there is nothing to read", () => {
  expect(readOnlyContents("").isEmpty).toBe(true);
  expect(contentsOf({ ops: [{ insert: " \n" }] }).isEmpty).toBe(true);
  expect(
    contentsOf({ ops: [{ insert: { image: "https://example.com/a.png" } }] })
      .isEmpty
  ).toBe(false);
});

it("shows only the picture of what is a picture and something else too", () => {
  const image = "https://example.com/a.png";
  const video = "https://example.com/tracker";
  const { ops } = contentsOf({
    ops: [{ insert: { video, image } }, { insert: { image: { video } } }],
  });
  expect(ops).toEqual([{ insert: { image } }, { insert: "[…]" }]);
});
