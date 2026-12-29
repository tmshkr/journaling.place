import type { VersionToReview } from "src/services/sync/review";

type Reviewed = Pick<
  VersionToReview,
  "reason" | "text" | "entry" | "isInPlace" | "canUse"
>;

const reasons = {
  edited: "This entry was changed in two places. Both texts were kept.",
  deleted:
    "This was written in an entry that was permanently deleted elsewhere.",
  locked: "This was written before your password was changed, and never synced.",
};

/** What the review dialog says about a version that was set aside. */
export function reviewText(version: Reviewed) {
  const { reason, text, entry } = version;
  // Its reason says so already if the entry was deleted.
  const isMissing = !entry && reason !== "deleted";
  const reading = text === null ? " without having read it" : "";
  return {
    description: isMissing
      ? `${reasons[reason]} The entry itself isn't in your journal any more.`
      : reasons[reason],
    hint: hintFor(version),
    question: `Discard this version${reading}? It can't be brought back.`,
  };
}

/** What using the version does, or why the user can't. */
function hintFor({ text, entry, isInPlace, canUse }: Reviewed) {
  if (!entry || text === null) return "";
  if (canUse) {
    const replaces =
      "Using this version replaces the text that the entry has now.";
    return entry.status === "TRASHED"
      ? `${replaces} The entry stays in the Trash.`
      : replaces;
  }
  if (isInPlace) return "The entry already has this text.";
  if (entry.isUnsaved) {
    return "Something typed in the entry isn't saved yet, so its text can't be replaced now.";
  }
  return "The text that the entry has now can't be read, so it can't be replaced.";
}
