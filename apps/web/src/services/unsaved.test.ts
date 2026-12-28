import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createText,
  findUnsaved,
  forgetUnsaved,
  noteFailed,
  noteSaved,
  noteUnsaved,
  waitForSaves,
} from "./unsaved";

const mocks = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));

const isWarning = () => mocks.dispatch.mock.calls.pop()?.[0].payload;
const textOf = (userId: string, id = "entry") => createText({ userId, id });

beforeEach(() => void vi.stubGlobal("window", new EventTarget()));
afterEach(forgetUnsaved);

it("finds an entry's unsaved text, only for its own account", () => {
  const text = textOf("me");
  expect(findUnsaved({ userId: "me", id: "entry" })).toBeUndefined();
  noteUnsaved(text);
  expect(findUnsaved({ userId: "me", id: "entry" })).toBe(text);
  expect(findUnsaved({ userId: "someone else", id: "entry" })).toBeUndefined();
  noteSaved(text);
  expect(findUnsaved({ userId: "me", id: "entry" })).toBeUndefined();
});

it("warns until every text that failed is saved", () => {
  const [one, two] = [textOf("me", "one"), textOf("me", "two")];
  noteUnsaved(one);
  expect(isWarning()).toBe(false);
  noteFailed(one);
  noteUnsaved(two);
  noteFailed(two);
  noteSaved(one);
  expect(isWarning()).toBe(true);
  noteSaved(two);
  expect(isWarning()).toBe(false);
});

it("ignores a save that fails after the text was given up", () => {
  const text = textOf("me");
  noteUnsaved(text);
  forgetUnsaved();
  noteFailed(text);
  expect(isWarning()).toBe(false);
  expect(findUnsaved({ userId: "me", id: "entry" })).toBeUndefined();
});

it("waits for the saves that are under way, not for those that failed", async () => {
  const text = textOf("me");
  noteUnsaved(text);
  const settled = vi.fn();
  const waiting = waitForSaves().then(settled);
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  noteFailed(text);
  await waiting;
  await waitForSaves();
});
