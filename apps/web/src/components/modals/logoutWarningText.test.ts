import { expect, it } from "vitest";
import { logoutWarningText } from "./logoutWarningText";

const textFor = (unsynced: Partial<Parameters<typeof logoutWarningText>[0]>) =>
  logoutWarningText({
    edits: 0,
    setAside: 0,
    unsaved: 0,
    isCertain: true,
    ...unsynced,
  });

it("says how many entries haven't synced, and that they stay", () => {
  expect(textFor({ edits: 3 })).toEqual({
    title: "3 entries haven't synced yet",
    lost: null,
    kept: [
      "If you log out anyway, they stay on this device, encrypted, and sync when you log in here again with the same account.",
    ],
  });
  expect(textFor({ edits: 1 })).toEqual({
    title: "1 entry hasn't synced yet",
    lost: null,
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
    lost: null,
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
    lost: "The latest text of 1 entry couldn't be saved on this device. If you log out now, that text is lost.",
    kept: [],
  });
  const both = textFor({ edits: 3, unsaved: 2 });
  expect(both.lost).toBe(
    "The latest text of 2 entries couldn't be saved on this device. If you log out now, that text is lost."
  );
  expect(both.kept).toEqual([
    "If you log out anyway, what is saved stays on this device, encrypted, and syncs when you log in here again with the same account.",
  ]);
});

it("says so if it can't tell", () => {
  expect(textFor({ isCertain: false })).toEqual({
    title: "Some entries may not have synced yet",
    lost: null,
    kept: [
      "If you log out anyway, what is saved stays on this device, encrypted, and syncs when you log in here again with the same account.",
    ],
  });
});
