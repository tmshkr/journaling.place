import { expect, it } from "vitest";
import { logoutWarningText } from "./logoutWarningText";

const textFor = (unsynced: Partial<Parameters<typeof logoutWarningText>[0]>) =>
  logoutWarningText({
    edits: 0,
    refused: 0,
    setAside: 0,
    setAsideBecause: { edited: unsynced.setAside ?? 0, deleted: 0, locked: 0 },
    unsaved: 0,
    isCertain: true,
    isTabSilent: false,
    isPasswordUnknown: false,
    ...unsynced,
  });

it("says how many entries haven't synced, and that they stay", () => {
  expect(textFor({ edits: 3 })).toEqual({
    title: "3 entries haven't synced yet",
    lost: [],
    kept: [
      "If you log out anyway, they stay on this device, encrypted, and sync when you log in here again with the same account.",
    ],
  });
  expect(textFor({ edits: 1 })).toEqual({
    title: "1 entry hasn't synced yet",
    lost: [],
    kept: [
      "If you log out anyway, it stays on this device, encrypted, and syncs when you log in here again with the same account.",
    ],
  });
});

it("explains versions that were set aside", () => {
  const other = textFor({ edits: 2, setAside: 1 });
  expect(other.title).toBe("2 entries haven't synced yet");
  expect(other.kept[1]).toBe(
    "This device also has 1 other version of an entry that was changed in two places. It's never synced. It stays here too, encrypted, for when you log in again."
  );
  expect(textFor({ setAside: 2 })).toEqual({
    title: "2 versions are only on this device",
    lost: [],
    kept: [
      "This device has 2 other versions of entries that were changed in two places. They're never synced. If you log out anyway, they stay here, encrypted, for when you log in again with the same account.",
    ],
  });
  expect(textFor({ setAside: 1 }).title).toBe(
    "1 version is only on this device"
  );
});

it("says which text would be lost", () => {
  expect(textFor({ edits: 1, unsaved: 1 })).toEqual({
    title: "1 entry hasn't synced yet",
    lost: [
      "The latest text of 1 entry couldn't be saved on this device. If you log out now, that text is lost.",
    ],
    kept: [],
  });
  const both = textFor({ edits: 3, unsaved: 2 });
  expect(both.lost).toEqual([
    "The latest text of 2 entries couldn't be saved on this device. If you log out now, that text is lost.",
  ]);
  expect(both.kept).toEqual([
    "If you log out anyway, what is saved stays on this device, encrypted, and syncs when you log in here again with the same account.",
  ]);
});

it("says so if it can't tell", () => {
  expect(textFor({ isCertain: false })).toEqual({
    title: "Some entries may not have synced yet",
    lost: [],
    kept: [
      "If you log out anyway, what is saved stays on this device, encrypted, and syncs when you log in here again with the same account.",
    ],
  });
});

it("says that another tab may have text, and what to do", () => {
  expect(textFor({ isCertain: false, isTabSilent: true })).toEqual({
    title: "Another tab may have unsaved text",
    lost: [
      "Another tab doesn't answer, and may have text that isn't saved yet. If you log out now, that text is lost. To keep it, stay logged in and open that tab first.",
    ],
    kept: [
      "If you log out anyway, what is saved stays on this device, encrypted, and syncs when you log in here again with the same account.",
    ],
  });
});

it("doesn't promise that an entry which the server refuses will sync", () => {
  expect(textFor({ edits: 1, refused: 1 })).toEqual({
    title: "1 entry hasn't synced yet",
    lost: [],
    kept: [
      "The server doesn't accept 1 entry, so it can't be synced. If you log out anyway, it stays on this device only, encrypted, for when you log in here again with the same account.",
    ],
  });
  expect(textFor({ edits: 5, refused: 2 }).kept).toEqual([
    "If you log out anyway, 3 entries stay on this device, encrypted, and sync when you log in here again with the same account.",
    "The server doesn't accept 2 entries, so they can't be synced. If you log out anyway, they stay on this device only, encrypted, for when you log in here again with the same account.",
  ]);
  expect(textFor({ edits: 2, refused: 1 }).kept[0]).toBe(
    "If you log out anyway, 1 entry stays on this device, encrypted, and syncs when you log in here again with the same account."
  );
});

it("says why versions were set aside, if it's the same for all", () => {
  const versions = (because: Partial<Record<string, number>>) => {
    const setAsideBecause = { edited: 0, deleted: 0, locked: 0, ...because };
    const { edited, deleted, locked } = setAsideBecause;
    const setAside = edited + deleted + locked;
    return textFor({ setAside, setAsideBecause }).kept[0].split(". ")[0];
  };
  expect(versions({ deleted: 1 })).toBe(
    "This device has 1 other version of an entry that was deleted elsewhere"
  );
  expect(versions({ locked: 2 })).toBe(
    "This device has 2 other versions of entries that need an earlier password"
  );
  expect(versions({ locked: 1 })).toBe(
    "This device has 1 other version of an entry that needs an earlier password"
  );
  expect(versions({ edited: 1, locked: 1 })).toBe(
    "This device has 2 other versions of entries"
  );
});

it("says which passwords to remember", () => {
  const password =
    "Your last password change may still go through. Remember both the old and the new password, because this notice is gone once you log out.";
  expect(textFor({ isPasswordUnknown: true })).toEqual({
    title: "Your password change isn't confirmed yet",
    lost: [],
    kept: [password],
  });
  expect(textFor({ isPasswordUnknown: true, edits: 1 })).toMatchObject({
    title: "1 entry hasn't synced yet",
    kept: [expect.stringContaining("it stays"), password],
  });
  // There may have been no change.
  const { kept } = textFor({ isPasswordUnknown: true, isCertain: false });
  expect(kept).toContainEqual(
    expect.stringMatching(/^If you've just changed your password, that may/)
  );
});
