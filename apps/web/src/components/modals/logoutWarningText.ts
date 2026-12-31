import type { Unsynced } from "src/store/logout";

const SAME_ACCOUNT = "when you log in here again with the same account";

/**
 * What to tell the user who logs out while something isn't synced: what is or
 * may be lost, and what stays on this device.
 */
export function logoutWarningText(unsynced: Unsynced) {
  const { unsaved, isCertain, isTabSilent, isPasswordUnknown } = unsynced;
  const lost: string[] = [];
  if (unsaved) {
    lost.push(
      `The latest text of ${countOf(unsaved, "entry", "entries")} couldn't be saved on this device. If you log out now, that text is lost.`
    );
  }
  if (isTabSilent) {
    lost.push(
      "Another tab doesn't answer, and may have text that isn't saved yet. If you log out now, that text is lost. To keep it, stay logged in and open that tab first."
    );
  }
  const kept = [
    ...keptEdits(unsynced),
    ...refusedEdits(unsynced),
    ...keptVersions(unsynced),
  ];
  if (isPasswordUnknown) {
    // If the app couldn't read about it, there may have been none.
    const change = isCertain
      ? "Your last password change"
      : "If you've just changed your password, that";
    kept.push(
      `${change} may still go through. Remember both the old and the new password, because this notice is gone once you log out.`
    );
  }
  return { title: titleOf(unsynced), lost, kept };
}

const countOf = (count: number, one: string, several: string) =>
  `${count} ${count === 1 ? one : several}`;

function titleOf({ edits, setAside, isCertain, isTabSilent }: Unsynced) {
  if (isTabSilent) return "Another tab may have unsaved text";
  if (!isCertain) return "Some entries may not have synced yet";
  if (edits) {
    return `${countOf(edits, "entry hasn't", "entries haven't")} synced yet`;
  }
  if (setAside) {
    return `${countOf(setAside, "version is", "versions are")} only on this device`;
  }
  return "Your password change isn't confirmed yet";
}

/** About the edits that sync later. */
function keptEdits({ edits, refused, unsaved, isCertain }: Unsynced) {
  const syncing = edits - refused;
  if (isCertain && (syncing <= 0 || edits === unsaved)) return [];
  let kept = "they stay on this device, encrypted, and sync";
  if (!isCertain || unsaved) {
    kept = "what is saved stays on this device, encrypted, and syncs";
  } else if (refused) {
    kept = `${countOf(syncing, "entry stays", "entries stay")} on this device, encrypted, and ${syncing === 1 ? "syncs" : "sync"}`;
  } else if (edits === 1) {
    kept = "it stays on this device, encrypted, and syncs";
  }
  return [`If you log out anyway, ${kept} ${SAME_ACCOUNT}.`];
}

/** About the edits that the server doesn't accept. */
function refusedEdits({ refused }: Unsynced) {
  if (!refused) return [];
  const [they, stay] = refused === 1 ? ["it", "it stays"] : ["they", "they stay"];
  return [
    `The server doesn't accept ${countOf(refused, "entry", "entries")}, so ${they} can't be synced. If you log out anyway, ${stay} on this device only, encrypted, for ${SAME_ACCOUNT}.`,
  ];
}

/** Why versions were set aside, for one entry and for several. */
const reasons = {
  edited: ["was changed in two places", "were changed in two places"],
  deleted: ["was deleted elsewhere", "were deleted elsewhere"],
  locked: ["needs an earlier password", "need an earlier password"],
};

function keptVersions({
  edits,
  setAside,
  setAsideBecause,
  isCertain,
}: Unsynced) {
  if (!setAside) return [];
  const isOnly = edits === 0 && isCertain;
  const isOne = setAside === 1;
  const has = isOnly ? "This device has" : "This device also has";
  const versions = countOf(
    setAside,
    "other version of an entry",
    "other versions of entries"
  );
  // Only if it's the same for all of them.
  const reason = (["edited", "deleted", "locked"] as const).find(
    (name) => setAsideBecause[name] === setAside
  );
  const because = reason ? ` that ${reasons[reason][isOne ? 0 : 1]}` : "";
  const never = isOne ? "It's never synced." : "They're never synced.";
  const stays = isOnly
    ? `If you log out anyway, ${isOne ? "it stays" : "they stay"} here, encrypted, for when you log in again with the same account.`
    : `${isOne ? "It stays" : "They stay"} here too, encrypted, for when you log in again.`;
  return [`${has} ${versions}${because}. ${never} ${stays}`];
}
