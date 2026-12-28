// Which version of an entry wins when this device and another one have both
// changed it. Nothing here reads or writes anything.
import type { PushRow } from "common/sync/schemas.ts";
import type { LocalEntry } from "./database";

type Stored = LocalEntry & { _deleted: boolean };

/**
 * Whether two states of an entry are the same version of it. RxDB asks this to
 * find what has to be sent or stored.
 *
 * @param a What RxDB takes the server's version to be, or that version itself.
 * @param b This device's version.
 * @param context What RxDB is about to do. Before it stores the server's copy
 *   it also has to see a difference in `version` and `dirty`, because storing
 *   that copy is what marks an entry as synced. For the same reason it has to
 *   send a change that was undone: the server then has it pulled again. So a
 *   dirty version only equals the very one that was pushed.
 */
export function sameVersion(a: Stored, b: Stored, context: string) {
  const same =
    a.contentId === b.contentId &&
    a.status === b.status &&
    a.iv === b.iv &&
    a._deleted === b._deleted;
  switch (context) {
    case "upstream-check-if-equal":
      return same && (!b.dirty || (a.dirty && a.updatedAt === b.updatedAt));
    case "downstream-check-if-equal-1":
      return same && a.version === b.version && a.dirty === b.dirty;
    default:
      return same;
  }
}

interface Conflict {
  mine: LocalEntry;
  server: LocalEntry;
  /** The server's version that mine was made from, if it had one. */
  base: PushRow["base"];
  /**
   * What this device sent of the server's version: exactly that, or its text
   * with another status, which was then changed elsewhere.
   */
  sent: "this version" | "this text" | "nothing";
}

/**
 * Decides which version of an entry to keep in place, and whether mine has to
 * be set aside for the user to review. If it isn't, nothing of it is lost.
 */
export function resolveConflict({ mine, server, base, sent }: Conflict): {
  entry: LocalEntry;
  setAside: LocalEntry | null;
} {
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
  if (sent === "this version") return keepMine();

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
  if (server.contentId === base?.contentId || sent === "this text") {
    const { status, trashedAt } = iChangedStatus ? mine : server;
    return keepMine({ status, trashedAt });
  }
  return { entry: server, setAside: mine };
}
