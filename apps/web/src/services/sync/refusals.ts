// The entries whose last edit couldn't be synced, as `refused` has them.
import type { PushRow, SyncEntry } from "common/sync/schemas.ts";
import {
  type JournalDatabase,
  type LocalEntry,
  read,
  type RefusedEntry,
} from "./database";

/** A refused entry, with whether to try it again though it wasn't edited. */
type Refusal = RefusedEntry & { retry: boolean };

/**
 * The rows of `refused`. They're in memory too, because RxDB doesn't wait for
 * the answer when it compares versions.
 */
export class Refusals {
  private rows = new Map<string, Refusal>();

  constructor(private db: JournalDatabase) {}

  get(id: string) {
    return this.rows.get(id);
  }

  /** Reads what is stored, and returns it. */
  async load(): Promise<Refusal[]> {
    for (const row of await read(this.db.refused.find())) {
      // Its key may have been added, or the user has discarded its text, or its
      // conflict wasn't dealt with yet. If it's refused again, add() forgets
      // the answer, so it isn't tried on and on.
      const retry =
        row.reason === "UNKNOWN_KEY" || !!row.isAnswered || row.server !== null;
      this.rows.set(row.id, { ...row.toMutableJSON(), retry });
    }
    return [...this.rows.values()];
  }

  /**
   * Notes that the entry can't be synced as it is. RxDB takes it as sent, so it
   * isn't tried again until it's edited.
   */
  async add(refusal: Omit<RefusedEntry, "server">) {
    await this.save({ ...refusal, server: null, retry: false });
  }

  /**
   * Notes the server's version of an entry, if it's refused and that version
   * isn't the one it was refused with. Returns whether that is so: the entry
   * then has to be pushed, for the change to be handled as a conflict. One that
   * needs an earlier password waits for that instead, and the server reports
   * the conflict when it's sent.
   */
  async noteChange(server: SyncEntry) {
    const refusal = this.rows.get(server.id);
    if (!refusal || refusal.reason === "UNKNOWN_KEY") return false;
    const { id, reason, base } = refusal;
    if (base?.contentId === server.contentId && base.status === server.status) {
      return false;
    }
    await this.save({ id, reason, base, server, retry: true });
    return true;
  }

  async remove(id: string) {
    if (!this.rows.has(id)) return;
    await (await read(this.db.refused.findOne(id)))?.remove();
    this.rows.delete(id);
  }

  /**
   * The version that the server had when this device changed the entry. RxDB
   * assumes that the server has whatever was pushed, so after a refusal it's
   * wrong, until a version from the server, which is never dirty, is stored.
   */
  baseOf(id: string, assumed?: LocalEntry): PushRow["base"] {
    const refusal = this.rows.get(id);
    if (refusal && assumed?.dirty !== false) return refusal.base;
    return assumed
      ? { contentId: assumed.contentId, status: assumed.status }
      : null;
  }

  private async save({ retry, ...refusal }: Refusal) {
    await this.db.refused.upsert(refusal);
    this.rows.set(refusal.id, { ...refusal, retry });
  }
}
