// Which version of an entry wins when this device and another one have both
// changed it. Nothing here reads or writes anything.
import type { PushRow } from "common/sync/schemas.ts";
import type { LocalEntry } from "./database";

type Stored = LocalEntry & { _deleted: boolean };

/**
 * Whether two states of an entry are the same version of it. RxDB asks this to
 * find what has to be sent or stored.
 *
 * @param context What RxDB is about to do. Before it stores the server's copy
 *   it also has to see a difference in `version` and `dirty`, because storing
 *   that copy is what marks an entry as synced.
 */
export function sameVersion(a: Stored, b: Stored, context: string) {
  const same =
    a.contentId === b.contentId &&
    a.status === b.status &&
    a.iv === b.iv &&
    a._deleted === b._deleted;
  if (context !== "downstream-check-if-equal-1") return same;
  return same && a.version === b.version && a.dirty === b.dirty;
}

interface Conflict {
  mine: LocalEntry;
  server: LocalEntry;
  /** The server's version that mine was made from, if it had one. */
  base: PushRow["base"];
  /** The server's version is one that this device sent. */
  alreadySent: boolean;
}

/**
 * Decides which version of an entry to keep in place, and whether mine has to
 * be set aside for the user to review. If it isn't, nothing of it is lost.
 */
export function resolveConflict({
  mine,
  server,
  base,
  alreadySent,
}: Conflict): { entry: LocalEntry; setAside: LocalEntry | null } {
  const keepMine = (fields: Partial<LocalEntry> = {}) => ({
    entry: { ...mine, ...fields, version: server.version, dirty: true },
    setAside: null,
  });
  const iChangedText =
    mine.status !== "DELETED" &&
    mine.contentId !== base?.contentId &&
    mine.contentId !== server.contentId;

  if (server.status === "DELETED") {
    return { entry: server, setAside: iChangedText ? mine : null };
  }
  if (mine.status === "DELETED") {
    // Only an entry in the trash can be deleted, so it was trashed at some
    // time, and the server would refuse the deletion for ever without one.
    return keepMine({ trashedAt: mine.trashedAt ?? mine.updatedAt });
  }
  if (alreadySent) return keepMine();

  const iChangedStatus = mine.status !== base?.status;
  if (!iChangedText) {
    if (!iChangedStatus || mine.status === server.status) {
      return { entry: server, setAside: null };
    }
    const { status, trashedAt, updatedAt } = mine;
    return {
      entry: { ...server, status, trashedAt, updatedAt, dirty: true },
      setAside: null,
    };
  }
  if (server.contentId === base?.contentId) {
    const { status, trashedAt } = iChangedStatus ? mine : server;
    return keepMine({ status, trashedAt });
  }
  return { entry: server, setAside: mine };
}
