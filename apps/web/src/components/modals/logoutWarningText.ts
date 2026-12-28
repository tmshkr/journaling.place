import type { Unsynced } from "src/store/logout";

const SAME_ACCOUNT = "when you log in here again with the same account";

/**
 * What to tell the user who logs out while something isn't synced: what is
 * lost, if anything, and what stays on this device.
 */
export function logoutWarningText({
  edits,
  setAside,
  unsaved,
  isCertain,
}: Unsynced) {
  return {
    title: titleOf({ edits, setAside, isCertain }),
    lost: unsaved
      ? `The latest text of ${countOf(unsaved, "entry", "entries")} couldn't be saved on this device. If you log out now, that text is lost.`
      : null,
    kept: [
      ...keptEdits({ edits, unsaved, isCertain }),
      ...keptVersions({ setAside, isOnly: edits === 0 && isCertain }),
    ],
  };
}

const countOf = (count: number, one: string, several: string) =>
  `${count} ${count === 1 ? one : several}`;

function titleOf({
  edits,
  setAside,
  isCertain,
}: Pick<Unsynced, "edits" | "setAside" | "isCertain">) {
  if (!isCertain) return "Some entries may not have synced yet";
  if (edits) {
    return `${countOf(edits, "entry hasn't", "entries haven't")} synced yet`;
  }
  return `${countOf(setAside, "version is", "versions are")} only on this device`;
}

function keptEdits({
  edits,
  unsaved,
  isCertain,
}: Pick<Unsynced, "edits" | "unsaved" | "isCertain">) {
  if (isCertain && edits === unsaved) return [];
  let kept = "they stay on this device, encrypted, and sync";
  if (!isCertain || unsaved) {
    kept = "what is saved stays on this device, encrypted, and syncs";
  } else if (edits === 1) {
    kept = "it stays on this device, encrypted, and syncs";
  }
  return [`If you log out anyway, ${kept} ${SAME_ACCOUNT}.`];
}

function keptVersions({
  setAside,
  isOnly,
}: {
  setAside: number;
  isOnly: boolean;
}) {
  if (!setAside) return [];
  const isOne = setAside === 1;
  const has = isOnly ? "This device has" : "This device also has";
  const versions = isOne
    ? "1 other version of an entry that was changed in two places. It's never synced."
    : `${setAside} other versions of entries that were changed in two places. They're never synced.`;
  const stay = isOne ? "it stays" : "they stay";
  const stays = isOnly
    ? `If you log out anyway, ${stay} here, encrypted, for when you log in again with the same account.`
    : `${isOne ? "It stays" : "They stay"} here too, encrypted, for when you log in again.`;
  return [`${has} ${versions} ${stays}`];
}
