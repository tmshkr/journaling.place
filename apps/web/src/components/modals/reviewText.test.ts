import { expect, it } from "vitest";
import { reviewText } from "./reviewText";

type Reviewed = Parameters<typeof reviewText>[0];
type Entry = NonNullable<Reviewed["entry"]>;

const entry: Entry = {
  contentId: "theirs",
  status: "ACTIVE",
  typedAt: 0,
  text: "theirs",
  problem: null,
  isUnsaved: false,
};
const textFor = (fields: Partial<Reviewed> = {}) =>
  reviewText({
    reason: "edited",
    text: "mine",
    entry,
    isInPlace: false,
    canUse: true,
    ...fields,
  });

it("says why there is another version", () => {
  expect(textFor().description).toBe(
    "This entry was changed in two places. Both texts were kept."
  );
  expect(textFor({ reason: "locked" }).description).toBe(
    "This was written before your password was changed, and never synced."
  );
  expect(textFor({ reason: "deleted", entry: null }).description).toBe(
    "This was written in an entry that was permanently deleted elsewhere."
  );
});

it("says when the entry isn't there any more", () => {
  for (const reason of ["edited", "locked"] as const) {
    expect(textFor({ reason, entry: null }).description).toContain(
      "The entry itself isn't in your journal any more."
    );
  }
});

it("says what using it does, or why it can't be used", () => {
  const hint = (fields: Partial<Reviewed>, ofEntry: Partial<Entry> = {}) =>
    textFor({ entry: { ...entry, ...ofEntry }, ...fields }).hint;
  const no = { canUse: false };

  expect(hint({})).toBe(
    "Using this version replaces the text that the entry has now."
  );
  expect(hint({}, { status: "TRASHED" })).toBe(
    "Using this version replaces the text that the entry has now. The entry stays in the Trash."
  );
  expect(hint({ ...no, isInPlace: true })).toContain("already has this text");
  expect(hint(no, { isUnsaved: true })).toContain("isn't saved yet");
  expect(hint(no, { text: null })).toContain("can't be read");
  // The panel says why.
  expect(hint({ ...no, text: null })).toBe("");
  expect(textFor({ ...no, entry: null }).hint).toBe("");
});

it("asks before discarding, and says so if the text wasn't readable", () => {
  expect(textFor().question).toBe(
    "Discard this version? It can't be brought back."
  );
  expect(textFor({ text: null }).question).toBe(
    "Discard this version without having read it? It can't be brought back."
  );
});
