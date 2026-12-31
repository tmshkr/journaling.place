import { expect, it } from "vitest";
import { reviewText } from "./reviewText";

type Reviewed = Parameters<typeof reviewText>[0];
type Entry = NonNullable<Reviewed["entry"]>;

const entry: Entry = {
  contentId: "theirs",
  status: "ACTIVE",
  isPending: false,
  isSynced: true,
  typedAt: 0,
  text: "theirs",
  problem: null,
  isUnsaved: false,
};
const textFor = (
  fields: Partial<Reviewed> = {},
  ofEntry: Partial<Entry> = {}
) =>
  reviewText({
    reason: "edited",
    text: "mine",
    problem: null,
    entry: { ...entry, ...ofEntry },
    isSameText: false,
    canUse: true,
    ...fields,
  });
const locked = {
  reason: "locked",
  text: null,
  problem: "locked",
  canUse: false,
} as const;

it("says why there is another version, and where the entry's text is from", () => {
  expect(textFor().description).toBe(
    "This entry was changed in two places, such as on two devices. It has the text that synced first, and the other one was kept here."
  );
  expect(textFor({}, { isSynced: false }).description).toBe(
    "This entry was changed in two places, such as on two devices. It has one of the texts, which hasn't synced yet, and the other one was kept here."
  );
  expect(textFor(locked).description).toBe(
    "The other version was written before your password was changed, and never synced. The entry has the text that synced."
  );
  expect(textFor({ reason: "deleted", entry: null }).description).toBe(
    "This was written in an entry that was permanently deleted elsewhere."
  );
});

it("says when the entry isn't there any more", () => {
  for (const reason of ["edited", "locked"] as const) {
    const { description } = textFor({ reason, entry: null });
    expect(description).toContain(
      "The entry itself isn't in your journal any more."
    );
    expect(description).not.toContain("It has");
  }
});

it("says what using it does, or why it can't be used", () => {
  const hint = (fields: Partial<Reviewed>, ofEntry: Partial<Entry> = {}) =>
    textFor(fields, ofEntry).hint;
  const no = { canUse: false };

  expect(hint({})).toBe(
    "Using the other version replaces the text that the entry has now."
  );
  expect(hint({}, { status: "TRASHED" })).toBe(
    "Using the other version replaces the text that the entry has now. The entry stays in the Trash."
  );
  expect(hint(no, { isUnsaved: true })).toContain("isn't saved yet");
  expect(hint(no, { text: null })).toContain("can't be read");
  expect(hint(locked)).toBe(
    "Without its password, the other version can only be discarded."
  );
  // The panel says why.
  expect(hint({ ...no, text: null, problem: "damaged" })).toBe("");
  expect(textFor({ ...no, entry: null }).hint).toBe("");
});

it("says that there is nothing to choose if the entry has the same text", () => {
  const same = textFor({ isSameText: true, canUse: false });
  expect(same.hint).toBe(
    "The entry already has this text, so nothing is lost if you clear the other version."
  );
  expect(same.description).not.toContain("It has");
});

it("says what happens to an entry that still has the text of the version", () => {
  const fields = { ...locked, isSameText: true };
  const pending = { isPending: true, isSynced: false };
  const { description, hint, discardQuestion } = textFor(fields, pending);
  expect(description).toBe(
    "This was written before your password was changed, and never synced."
  );
  for (const text of [hint, discardQuestion]) {
    expect(text).toContain(
      "the entry gets the text that synced before, or goes if none did, unless the server already has this one"
    );
  }
});

it("asks before a text is lost, and says so if it wasn't readable", () => {
  expect(textFor().discardQuestion).toBe(
    "Discard the other version? It can't be brought back."
  );
  expect(textFor(locked).discardQuestion).toBe(
    "Discard the other version without having read it? It can't be brought back."
  );
  expect(textFor().useQuestion).toBe(
    "Replace the text that the entry has now? It's replaced on all your devices, and can't be brought back."
  );
});
