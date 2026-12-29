// Random edits, trashes and deletions on this device and elsewhere, while the
// connection, the storage, the tab and the password fail or change. Whatever
// happens, no text may be lost and everything has to end up synced.
//
// Each test is named after its seed. To repeat one, run it with
// `-t "seed 12 "`. The same steps are then taken, but the timing can differ. To
// try others, change `seeds`.
import "fake-indexeddb/auto";
import type { SyncEntry } from "common/sync/schemas.ts";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { decrypt } from "../cipher";
import * as keyring from "../keyring";
import { type LocalEntry, read } from "./database";
import {
  changePasswordElsewhere,
  deleteElsewhere,
  failStorage,
  type Key,
  key,
  makeCurrent,
  newKey,
  onServer,
  openTab,
  server,
  trashElsewhere,
  writtenElsewhere,
} from "./testSetup";

vi.mock("../localForage", () => import("./memoryStorage"));

const seeds = Array.from({ length: 30 }, (_, index) => index + 1);
const STEPS = 20;

/** Numbers from 0 to 1 that are the same for the same seed (mulberry32). */
function randomNumbers(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// Deriving a key is slow, and each test starts with one of its own.
let nextKeys: Key[];
beforeAll(async () => {
  nextKeys = await Promise.all(["second", "third"].map(newKey));
});

const unhandled: unknown[] = [];
const noteUnhandled = (error: unknown) => unhandled.push(error);
beforeEach(() => void process.on("unhandledRejection", noteUnhandled));
afterEach(() => void process.off("unhandledRejection", noteUnhandled));

/** Follows every version of every text, to find out whether one is lost. */
function createHistory() {
  /** What each version says, by `contentId`. */
  const texts = new Map<string, string>();
  /** The version that each one written here was made from. */
  const madeFrom = new Map<string, string>();
  const writtenHere = new Set<string>();
  /** Versions that the user deleted with their entry. */
  const discarded = new Set<string>();
  const onServer = new Set<string>();
  const problems: string[] = [];

  /** A version and those it was made from. */
  function* lineOf(contentId?: string) {
    for (; contentId; contentId = madeFrom.get(contentId)) yield contentId;
  }

  // Notes what the server gets, from here and elsewhere.
  const { write } = server;
  server.write = (entry, versions) => {
    const before = server.entries.get(entry.id);
    if (before?.status === "DELETED" && entry.status !== "DELETED") {
      problems.push(`${entry.id} came back`);
    }
    // A deletion here wins over an edit elsewhere, so that isn't one.
    const isNewText =
      entry.status !== "DELETED" &&
      before &&
      before.contentId !== entry.contentId;
    if (isNewText && madeFrom.has(entry.contentId)) {
      if (![...lineOf(entry.contentId)].includes(before.contentId)) {
        problems.push(`${texts.get(before.contentId)} was overwritten`);
      }
    }
    onServer.add(entry.contentId);
    write.call(server, entry, versions);
  };

  return {
    texts,
    problems,
    noteEdit(contentId: string, from: string, text: string) {
      texts.set(contentId, text);
      madeFrom.set(contentId, from);
      writtenHere.add(contentId);
    },
    forgetEdit(contentId: string) {
      writtenHere.delete(contentId);
    },
    noteDeletion(contentId: string) {
      for (const version of lineOf(contentId)) discarded.add(version);
    },
    /** The texts written here that are neither in `kept` nor on the server. */
    lost(kept: string[]) {
      const isKept = new Set(
        kept.flatMap((contentId) => [...lineOf(contentId)])
      );
      for (const contentId of writtenHere) {
        // It was replaced here by one that did arrive.
        if (!onServer.has(contentId)) continue;
        for (const version of lineOf(contentId)) isKept.add(version);
      }
      return [...writtenHere]
        .filter((version) => !isKept.has(version) && !discarded.has(version))
        .map((version) => texts.get(version));
    },
  };
}

it.each(seeds)("seed %i loses nothing and ends up synced", async (seed) => {
  const random = randomNumbers(seed);
  // Apart, because how often the storage is used depends on the timing.
  const storageRandom = randomNumbers(seed + 1_000_000);
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
  const steps: string[] = [];

  unhandled.length = 0;
  const history = createHistory();
  const ids = await onServer("a", "b", "c");
  for (const [index, id] of ids.entries()) {
    history.texts.set(server.entries.get(id)!.contentId, "abc"[index]);
  }
  const deletedHere = new Set<string>();
  const allKeys = [key, ...nextKeys];
  const keysToCome = [...nextKeys];

  const hasFailingStorage = random() < 0.5;
  let storageFails = hasFailingStorage;
  for (const method of ["query", "findDocumentsById", "bulkWrite"] as const) {
    failStorage(method, (collection, _rows, context) => {
      if (!storageFails || collection.startsWith("_")) return false;
      // The user would see that an edit failed.
      const isEdit =
        method === "bulkWrite" &&
        collection === "entries" &&
        !context.startsWith("replication");
      return !isEdit && storageRandom() < 0.04;
    });
  }

  /** Opens the database, and tries again if that fails, as the app does. */
  async function open(): ReturnType<typeof openTab> {
    try {
      return await openTab();
    } catch (error) {
      if ((error as Error).name !== "UnknownError") throw error;
      return open();
    }
  }

  let tab = await open();
  tab.sync();

  /** Does what the app does once the user has entered the new password. */
  async function enterNewPassword() {
    if (!tab.on.staleKey.mock.calls.length) return;
    tab.on.staleKey.mockClear();
    await makeCurrent(key);
    tab.sync();
  }

  /** Changes an entry unless it's deleted, and returns what it was before. */
  async function changeHere(
    id: string,
    change: (entry: LocalEntry) => Partial<LocalEntry> | undefined
  ) {
    let before: LocalEntry | undefined;
    const doc = await read(tab.db.entries.findOne(id));
    await doc?.incrementalModify((entry) => {
      const changes = entry.status === "DELETED" ? undefined : change(entry);
      before = changes && { ...entry };
      const updatedAt = new Date().toISOString();
      return changes ? { ...entry, ...changes, dirty: true, updatedAt } : entry;
    });
    return before;
  }

  const existsElsewhere = (id: string) =>
    (server.entries.get(id)?.status ?? "DELETED") !== "DELETED";
  const actions: Record<string, [number, (id: string) => unknown]> = {
    edit: [
      8,
      async (id) => {
        const text = `here ${steps.length}`;
        const encrypted = await keyring.encryptEntry(text);
        const before = await changeHere(id, ({ contentId: from }) => {
          // Before it's written, because it can be sent right after that.
          history.noteEdit(encrypted.contentId, from, text);
          return encrypted;
        });
        // The entry was deleted elsewhere just then.
        if (!before) history.forgetEdit(encrypted.contentId);
      },
    ],
    create: [
      1,
      async () => {
        const text = `new ${steps.length}`;
        const encrypted = await keyring.encryptEntry(text);
        const entry = await writtenElsewhere(text, encrypted);
        history.noteEdit(entry.contentId, "nothing", text);
        await tab.db.entries.insert({ ...entry, version: 0, dirty: true });
        ids.push(entry.id);
      },
    ],
    trash: [
      2,
      (id) =>
        changeHere(id, () => ({
          status: "TRASHED",
          trashedAt: new Date().toISOString(),
        })),
    ],
    restore: [
      2,
      (id) => changeHere(id, () => ({ status: "ACTIVE", trashedAt: null })),
    ],
    delete: [
      1,
      async (id) => {
        const before = await changeHere(id, ({ status }) =>
          status === "TRASHED"
            ? { status: "DELETED", ciphertext: null, iv: null, prompt: null }
            : undefined
        );
        if (!before) return;
        deletedHere.add(id);
        history.noteDeletion(before.contentId);
      },
    ],
    "edit elsewhere": [
      4,
      async (id) => {
        if (!existsElsewhere(id)) return;
        const { salt } = server;
        const text = `elsewhere ${steps.length}`;
        const entry = await writtenElsewhere(text);
        // The entry may have been deleted, or the password changed, meanwhile.
        if (!existsElsewhere(id) || server.salt !== salt) return;
        const { ciphertext, iv, contentId } = entry;
        history.texts.set(contentId, text);
        server.write({
          ...server.entries.get(id)!,
          ciphertext,
          iv,
          contentId,
        });
        server.signal();
      },
    ],
    "trash elsewhere": [1, (id) => existsElsewhere(id) && trashElsewhere(id)],
    "delete elsewhere": [
      0.5,
      (id) => existsElsewhere(id) && deleteElsewhere(id),
    ],
    "lose replies or stop that": [
      1.5,
      () => (tab.connection.losesReplies = !tab.connection.losesReplies),
    ],
    "go offline or online": [
      1.5,
      () => (tab.connection.offline = !tab.connection.offline),
    ],
    "restart the tab": [
      1.5,
      async () => {
        const { connection } = tab;
        await tab.shutDown();
        tab = await open();
        Object.assign(tab.connection, connection);
        tab.sync();
      },
    ],
    "change the password elsewhere": [
      0.7,
      async () => {
        const next = keysToCome.shift();
        if (next) await changePasswordElsewhere(next);
      },
    ],
    "enter the new password": [3, enterNewPassword],
  };
  const weighted = Object.entries(actions).flatMap(([name, [weight]]) =>
    Array<string>(weight * 10).fill(name)
  );

  try {
    for (let step = 0; step < STEPS; step++) {
      const name = pick(weighted);
      const id = pick(ids);
      const pause = random() < 0.6 ? random() * 15 : 0;
      steps.push(`${name} (${id})`);
      try {
        await actions[name][1](id);
      } catch (error) {
        // A read that failed. The app would tell the user.
        if ((error as Error).name !== "UnknownError") throw error;
        steps.push("  failed");
      }
      if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
    }

    storageFails = false;
    tab.connection.offline = false;
    tab.connection.losesReplies = false;
    server.signal();

    let entries: LocalEntry[] = [];
    let refused: string[] = [];
    await vi.waitFor(
      async () => {
        await enterNewPassword();
        const docs = await read(tab.db.entries.find());
        entries = docs.map((doc) => doc.toMutableJSON());
        refused = (await read(tab.db.refused.find())).map(({ id }) => id);
        const synced = entries.filter(({ id }) => !refused.includes(id));
        expect(synced.filter(({ dirty }) => dirty)).toEqual([]);
        const version = ({ id, contentId, status }: SyncEntry) =>
          `${id} ${contentId} ${status}`;
        const there = [...server.entries.values()].filter(
          ({ id, status }) => status !== "DELETED" && !refused.includes(id)
        );
        expect(synced.map(version).sort()).toEqual(there.map(version).sort());
      },
      { interval: 5, timeout: 4000 }
    );

    expect(history.problems).toEqual([]);
    // Every key is still known here, and nothing is too large.
    expect(refused).toEqual([]);
    for (const id of deletedHere) {
      expect(server.entries.get(id)?.status ?? "DELETED").toBe("DELETED");
    }
    const setAside = (await read(tab.db.setAside.find())).map(
      (row) => row.toMutableJSON().entry
    );
    expect(history.lost(setAside.map(({ contentId }) => contentId))).toEqual(
      []
    );

    // Each text is still what it was, with the key that its salt stands for.
    const bytes = (text: string) => new Uint8Array(Buffer.from(text, "base64"));
    const onServerNow = [...server.entries.values()].map((entry) => ({
      ...entry,
      salt: server.salt,
    }));
    for (const entry of [...onServerNow, ...entries, ...setAside]) {
      if (!entry.ciphertext) continue;
      const { key } = allKeys.find(({ salt }) => salt === entry.salt)!;
      const text = decrypt(bytes(entry.ciphertext), bytes(entry.iv!), key);
      await expect(text).resolves.toBe(history.texts.get(entry.contentId));
    }
    expect(unhandled).toEqual([]);
  } catch (error) {
    const reported = tab.on.error.mock.calls.map(([error]) => String(error));
    (error as Error).message += [
      `\n\nSeed ${seed}, ${hasFailingStorage ? "with" : "without"} storage failures`,
      ...steps,
      `Reported: ${reported.slice(-5).join(", ")}`,
    ].join("\n");
    throw error;
  }
});
