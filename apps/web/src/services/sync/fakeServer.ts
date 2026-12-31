// The `sync` procedures with entries kept in memory, for the tests. It decides
// about each pushed row, and validates input, with the server's own code.
import { createRouterClient, eventIterator, ORPCError, os } from "@orpc/server";
import {
  base64Schema,
  changePasswordSchema,
  type KeyCheck,
  keyCheckSchema,
  MAX_CIPHERTEXT_BYTES,
  pushRowSchema,
  type PushRow,
  type SyncEntry,
} from "common/sync/schemas.ts";
import { decidePush } from "trpc-server/src/sync/decidePush.ts";
import { z } from "zod";
import { decrypt, encrypt } from "../cipher";
import type { SyncApi } from "./replication";

type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

type Stored = SyncEntry & { syncSeq: number };

/** One device's connection to the server, and what goes wrong with it. */
export interface Connection {
  offline?: boolean;
  /** Saves what is pushed, but the device never hears of it. */
  losesReplies?: boolean;
  /** Runs before the server handles a pull or a push. */
  beforePull?: (input: { after: number }) => unknown;
  /** Runs between saving what is pushed and replying. */
  beforePushReply?: () => unknown;
  /** Thrown in place of handling a push. */
  pushError?: Error;
  /** Runs before the server handles a password change made on this device. */
  beforeChange?: () => unknown;
  /** Runs between carrying out a password change and replying. */
  beforeChangeReply?: () => unknown;
}

export class FakeServer {
  entries = new Map<string, Stored>();
  /** Ids of entries that belong to another account. */
  notYours = new Set<string>();
  maxCiphertextBytes = MAX_CIPHERTEXT_BYTES;
  /** The most entries that it returns at a time, whatever it's asked for. */
  maxPage = Infinity;
  /** The ids in each push that was let through or refused. */
  pushes: string[][] = [];
  /** Every row that was pushed, as it was sent. */
  received: PushRow[] = [];
  /** The check of the current salt's key, if the account has one. */
  keyCheck: KeyCheck | null = null;
  private seq = 0;
  private watchers = new Set<() => void>();

  constructor(public salt: string | null) {}

  /** Saves an entry as another device would, or an acknowledgement of it. */
  write(entry: SyncEntry, versions = 1) {
    const { version = 0 } = this.entries.get(entry.id) ?? {};
    this.entries.set(entry.id, {
      ...entry,
      version: version + versions,
      syncSeq: ++this.seq,
    });
  }

  /** Backs up the entries, and returns the function that restores them. */
  backUp() {
    const entries = new Map(this.entries);
    const { seq } = this;
    return () => {
      this.entries = new Map(entries);
      this.seq = seq;
    };
  }

  signal() {
    this.watchers.forEach((wake) => wake());
  }

  /** What another device's password change does to every entry. */
  async changePassword(oldKey: CryptoKey, newKey: CryptoKey, newSalt: string) {
    const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64"));
    const text = (data: ArrayBuffer | Uint8Array) =>
      Buffer.from(data as Uint8Array).toString("base64");
    // All at once, like the server's transaction: if anything is written while
    // the entries are encrypted, this starts over.
    let changed: SyncEntry[];
    let seq: number;
    do {
      seq = this.seq;
      changed = [];
      for (const entry of [...this.entries.values()]) {
        if (!entry.ciphertext || !entry.iv) continue;
        const plaintext = await decrypt(
          bytes(entry.ciphertext),
          bytes(entry.iv),
          oldKey
        );
        const { ciphertext, iv } = await encrypt(plaintext, newKey);
        changed.push({
          ...entry,
          ciphertext: text(ciphertext),
          iv: text(iv),
          salt: newSalt,
        });
      }
    } while (seq !== this.seq);
    changed.forEach((entry) => this.write(entry));
    this.salt = newSalt;
    this.keyCheck = null;
    this.signal();
  }

  connect(connection: Connection) {
    const online = () => {
      if (connection.offline) throw new Error("offline");
    };
    const router = {
      pull: os
        .input(
          z.object({
            after: z.number().int().nonnegative(),
            limit: z.number().int().min(1).max(20),
          })
        )
        .handler(async ({ input }) => {
          online();
          await connection.beforePull?.(input);
          return this.pull(input);
        }),
      push: os
        .input(
          z.object({
            salt: base64Schema,
            rows: z
              .array(pushRowSchema)
              .max(20)
              .refine(
                (rows) =>
                  new Set(rows.map(({ entry }) => entry.id)).size ===
                  rows.length,
                "The same entry twice"
              ),
          })
        )
        .handler(async ({ input }) => {
          online();
          if (connection.pushError) throw connection.pushError;
          const conflicts = this.push(input);
          this.signal();
          await connection.beforePushReply?.();
          if (connection.losesReplies) throw new Error("connection lost");
          return { conflicts };
        }),
      changePassword: os
        .input(changePasswordSchema)
        .handler(async ({ input }) => {
          online();
          await connection.beforeChange?.();
          const result = this.replaceAll(input);
          this.signal();
          await connection.beforeChangeReply?.();
          return result;
        }),
      getKeyCheck: os.handler(() => {
        online();
        return { salt: this.salt, keyCheck: this.keyCheck };
      }),
      addKeyCheck: os
        .input(z.object({ salt: base64Schema, keyCheck: keyCheckSchema }))
        .handler(({ input }) => {
          online();
          if (input.salt !== this.salt) {
            throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
          }
          this.keyCheck ??= input.keyCheck;
          return { salt: this.salt, keyCheck: this.keyCheck };
        }),
      changes: os
        .output(eventIterator(z.literal("changed")))
        .handler(({ signal }) => {
          online();
          return this.changes(signal);
        }),
    };
    const client = createRouterClient(router);
    return client satisfies SyncApi;
  }

  private async *changes(signal?: AbortSignal) {
    let waiting = true;
    let wake = () => {};
    const onChange = () => {
      waiting = true;
      wake();
    };
    signal?.addEventListener("abort", () => wake());
    this.watchers.add(onChange);
    try {
      while (!signal?.aborted) {
        if (!waiting) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        waiting = false;
        yield "changed" as const;
      }
    } finally {
      this.watchers.delete(onChange);
    }
  }

  /** The password change that the device on this connection asks for. */
  private replaceAll({ salt, newSalt, ...input }: ChangePasswordInput) {
    if (salt !== this.salt) {
      throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
    }
    const all = [...this.entries.values()];
    const isNewer = all.some(({ syncSeq }) => syncSeq > input.checkpoint);
    if (isNewer || input.checkpoint > this.seq) {
      throw new ORPCError("CONFLICT", { data: { reason: "OUT_OF_DATE" } });
    }
    const sent = new Map(input.entries.map((entry) => [entry.id, entry]));
    const hasEach = all.every(({ id, ciphertext }) => !ciphertext || sent.has(id));
    if (!hasEach || [...sent.keys()].some((id) => !this.entries.has(id))) {
      throw new ORPCError("BAD_REQUEST");
    }
    this.salt = newSalt;
    this.keyCheck = input.keyCheck;
    sent.forEach((text, id) =>
      this.write({ ...this.entries.get(id)!, ...text, salt: newSalt })
    );
    return { checkpoint: this.seq };
  }

  private pull({ after, limit }: { after: number; limit: number }) {
    const pageSize = Math.min(limit, this.maxPage);
    const entries = [...this.entries.values()]
      .filter(({ syncSeq }) => after > this.seq || syncSeq > after)
      .sort((a, b) => a.syncSeq - b.syncSeq)
      .slice(0, pageSize);
    const isLast = entries.length < pageSize;
    return {
      entries: entries.map((entry) => this.toSyncEntry(entry)),
      checkpoint: isLast ? this.seq : entries[pageSize - 1].syncSeq,
      isLast,
      salt: this.salt,
    };
  }

  private toSyncEntry({ syncSeq, ...entry }: Stored): SyncEntry {
    return { ...entry, salt: this.salt ?? "" };
  }

  private push({ salt, rows }: { salt: string; rows: PushRow[] }) {
    this.pushes.push(rows.map(({ entry }) => entry.id));
    this.received.push(...rows);
    if (salt !== this.salt || rows.some(({ entry }) => entry.salt !== salt)) {
      throw new ORPCError("CONFLICT", { data: { reason: "STALE_KEY" } });
    }
    const tooLarge = rows.find(
      ({ entry }) =>
        Buffer.byteLength(entry.ciphertext ?? "", "base64") >
        this.maxCiphertextBytes
    );
    if (tooLarge) {
      throw new ORPCError("PAYLOAD_TOO_LARGE", {
        data: { reason: "TOO_LARGE", id: tooLarge.entry.id },
      });
    }

    // All or nothing, as in a transaction.
    const before = { entries: new Map(this.entries), seq: this.seq };
    try {
      return rows.flatMap((row) => this.applyRow(row) ?? []);
    } catch (error) {
      this.entries = before.entries;
      this.seq = before.seq;
      throw error;
    }
  }

  /** Returns the server's version of the entry if the row conflicts with it. */
  private applyRow(row: PushRow) {
    const { entry } = row;
    if (this.notYours.has(entry.id)) {
      throw new ORPCError("NOT_FOUND", { data: { id: entry.id } });
    }
    const current = this.entries.get(entry.id) ?? null;
    const decision = decidePush(current, row);
    if (decision === "conflict") return this.toSyncEntry(current!);
    if (decision === "acknowledge") return this.write(current!, 0);

    const isDeleted = entry.status === "DELETED";
    const keepsText = current?.contentId === entry.contentId;
    const hasNewText =
      entry.ciphertext && Buffer.from(entry.iv ?? "", "base64").length === 12;
    if (!isDeleted && !keepsText && !hasNewText) {
      throw new ORPCError("BAD_REQUEST", { data: { id: entry.id } });
    }
    const { ciphertext, iv } = isDeleted
      ? { ciphertext: null, iv: null }
      : keepsText
        ? current
        : entry;
    // A device's clock can be wrong.
    const now = new Date().toISOString();
    const notAfterNow = (date: string) => (date < now ? date : now);
    const updatedAt = notAfterNow(entry.updatedAt);
    const trashedAt = entry.trashedAt
      ? notAfterNow(entry.trashedAt)
      : (current?.trashedAt ?? (entry.status === "TRASHED" ? updatedAt : null));
    this.write(
      {
        ...entry,
        ciphertext,
        iv,
        updatedAt,
        trashedAt: entry.status === "ACTIVE" ? null : trashedAt,
        createdAt: current?.createdAt ?? notAfterNow(entry.createdAt),
        prompt: isDeleted ? null : current ? current.prompt : entry.prompt,
      },
      decision === "trashThenDelete" ? 2 : 1
    );
  }
}
