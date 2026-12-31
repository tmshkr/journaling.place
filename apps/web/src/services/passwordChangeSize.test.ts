import { expect, it } from "vitest";
import { isTooLarge, MAX_MESSAGE_LENGTH } from "./passwordChangeSize";

// Only the length of a text counts, so none of that length is needed.
const entry = (length: number) => ({ ciphertext: { length } });

it("leaves room for the rest of the message below the server's limit", () => {
  expect(MAX_MESSAGE_LENGTH).toBeLessThan(100 * 1024 * 1024);
  expect(isTooLarge([entry(MAX_MESSAGE_LENGTH - 1000)])).toBe(false);
  expect(isTooLarge([entry(MAX_MESSAGE_LENGTH)])).toBe(true);
});

it("adds up the entries, with what comes with each of them", () => {
  const half = MAX_MESSAGE_LENGTH / 2;
  expect(isTooLarge([entry(half - 1000), entry(half - 1000)])).toBe(false);
  expect(isTooLarge([entry(half), entry(half)])).toBe(true);
  const emptyish = Array.from({ length: MAX_MESSAGE_LENGTH / 100 }, () => entry(4));
  expect(isTooLarge(emptyish)).toBe(true);
});

it("counts at least what an entry really takes", () => {
  const ciphertext = "A".repeat(400);
  const real = { id: "a".repeat(24), ciphertext, iv: "B".repeat(16) };
  const count = Math.ceil(MAX_MESSAGE_LENGTH / JSON.stringify([real]).length);
  expect(isTooLarge(Array.from({ length: count }, () => real))).toBe(true);
});
