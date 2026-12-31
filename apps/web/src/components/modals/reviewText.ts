import type { VersionToReview } from "src/services/sync/review";

type Reviewed = Pick<
  VersionToReview,
  "reason" | "text" | "problem" | "entry" | "isSameText" | "canUse"
>;

/** The text may have been sent before, with the answer lost. */
const OUTCOME =
  "the entry gets the text that synced before, or goes if none did, unless the server already has this one";

const MISSING = "The entry itself isn't in your journal any more.";

/** What the review dialog says about a version that was set aside. */
export function reviewText(version: Reviewed) {
  const { text, entry } = version;
  const reading = text === null ? " without having read it" : "";
  const discardQuestion = `Discard the other version${reading}? It can't be brought back.`;
  return {
    description: describe(version),
    hint: hintFor(version),
    discardQuestion: entry?.isPending
      ? `${discardQuestion} Then ${OUTCOME}.`
      : discardQuestion,
    useQuestion:
      "Replace the text that the entry has now? It's replaced on all your devices, and can't be brought back.",
  };
}

/** Why there is another version, and where the entry's own text came from. */
function describe({ reason, entry, isSameText }: Reviewed) {
  if (reason === "deleted") {
    return "This was written in an entry that was permanently deleted elsewhere.";
  }
  const isEntryShown = entry && !isSameText;
  if (reason === "edited") {
    const changed =
      "This entry was changed in two places, such as on two devices.";
    if (!entry) return `${changed} ${MISSING}`;
    if (!isEntryShown) return changed;
    return entry.isSynced
      ? `${changed} It has the text that synced first, and the other one was kept here.`
      : `${changed} It has one of the texts, which hasn't synced yet, and the other one was kept here.`;
  }
  const written =
    "was written before your password was changed, and never synced.";
  if (!entry) return `This ${written} ${MISSING}`;
  if (!isEntryShown) return `This ${written}`;
  return entry.isSynced
    ? `The other version ${written} The entry has the text that synced.`
    : `The other version ${written}`;
}

/** What using the version does, or why the user can't. */
function hintFor({ text, problem, entry, isSameText, canUse }: Reviewed) {
  if (entry?.isPending) {
    return `The entry on this device still has this text. If you discard it${
      text === null ? "" : " or save it as a new entry"
    }, ${OUTCOME}.`;
  }
  if (isSameText) {
    return "The entry already has this text, so nothing is lost if you clear the other version.";
  }
  if (problem === "locked") {
    return "Without its password, the other version can only be discarded.";
  }
  if (!entry || text === null) return "";
  if (canUse) {
    const replaces =
      "Using the other version replaces the text that the entry has now.";
    return entry.status === "TRASHED"
      ? `${replaces} The entry stays in the Trash.`
      : replaces;
  }
  if (entry.isUnsaved) {
    return "Something typed in the entry isn't saved yet, so its text can't be replaced now.";
  }
  return "The text that the entry has now can't be read, so it can't be replaced.";
}
