import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeLocks } from "./fakeLocks";
import { tabsWithUnsavedText, thisTab } from "./locks";
import {
  createText,
  findUnsaved,
  forgetUnsaved,
  hasUnsavedOf,
  noteFailed,
  noteSaved,
  noteUnsaved,
  onUnsavedChange,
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

it("tells whose text isn't saved, and when that changes", () => {
  const seen: boolean[] = [];
  const stop = onUnsavedChange(() => seen.push(hasUnsavedOf("me")));
  const text = textOf("me");
  noteUnsaved(text);
  expect(hasUnsavedOf("someone else")).toBe(false);
  noteSaved(text);
  stop();
  noteUnsaved(text);
  expect(seen).toEqual([true, false]);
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

// It tells a logout in another tab about the text, even if this tab is too busy
// or frozen to answer. The browser releases it if the tab crashes.
it("holds a lock from the first keystroke until everything is saved", async () => {
  vi.stubGlobal("navigator", { locks: new FakeLocks() });
  const [one, two] = [textOf("me", "one"), textOf("me", "two")];
  noteUnsaved(one);
  expect(await tabsWithUnsavedText("me")).toEqual([thisTab]);
  expect(await tabsWithUnsavedText("someone else")).toEqual([]);

  noteUnsaved(two);
  noteSaved(one);
  expect(await tabsWithUnsavedText("me")).toEqual([thisTab]);
  noteSaved(two);
  await vi.waitFor(async () =>
    expect(await tabsWithUnsavedText("me")).toEqual([])
  );

  noteUnsaved(one);
  expect(await tabsWithUnsavedText("me")).toEqual([thisTab]);
  forgetUnsaved();
  await vi.waitFor(async () =>
    expect(await tabsWithUnsavedText("me")).toEqual([])
  );
});

it("can't tell which tabs have such text in a browser without locks", async () => {
  vi.stubGlobal("navigator", {});
  noteUnsaved(textOf("me"));
  expect(await tabsWithUnsavedText("me")).toBeNull();
});
