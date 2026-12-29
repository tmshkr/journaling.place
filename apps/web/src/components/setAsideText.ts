import type { SetAsideVersion } from "src/store/setAside";

/** Tells how many entries have versions that the user hasn't reviewed. */
export function setAsideText(versions: Pick<SetAsideVersion, "entryId">[]) {
  const entries = new Set(versions.map(({ entryId }) => entryId)).size;
  const hasSeveral = versions.length > entries;
  return `${entries === 1 ? "1 entry has" : `${entries} entries have`} ${
    hasSeveral ? "other versions" : "another version"
  }`;
}
