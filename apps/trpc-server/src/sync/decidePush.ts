import type { PushRow, SyncEntry } from "common/sync/schemas.ts";

type Version = Pick<SyncEntry, "contentId" | "status">;

export type PushDecision =
  | "insert"
  | "update"
  | "trashThenDelete"
  | "acknowledge"
  | "conflict";

/**
 * What to do with a pushed entry, given the server's version of it, if any.
 */
export function decidePush(
  current: Version | null,
  { entry, base }: PushRow,
): PushDecision {
  if (!current) return "insert";
  // Nothing brings a deleted entry back.
  if (current.status === "DELETED") {
    return entry.status === "DELETED" ? "acknowledge" : "conflict";
  }
  // Already saved, such as by a push whose reply was lost.
  if (isSame(current, entry)) return "acknowledge";
  // The server's version changed since the device saw it.
  if (!base || !isSame(current, base)) return "conflict";
  // An active entry is only deleted if it was trashed on the way.
  if (current.status === "ACTIVE" && entry.status === "DELETED") {
    return entry.trashedAt ? "trashThenDelete" : "conflict";
  }
  return "update";
}

const isSame = (a: Version, b: Version) =>
  a.contentId === b.contentId && a.status === b.status;
