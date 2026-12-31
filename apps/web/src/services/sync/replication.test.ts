import "fake-indexeddb/auto";
import { ORPCError } from "@orpc/server";
import { RxStorageInstanceDexie } from "rxdb/plugins/storage-dexie";
import { describe, expect, it, vi } from "vitest";
import * as keyring from "../keyring";
import { removeDatabase } from "./database";
import { FakeServer } from "./fakeServer";
import { cryptoItems } from "./memoryStorage";
import { startReplication, type SyncApi } from "./replication";
import { markDiscarded, setAside } from "./setAside";
import {
  deleteElsewhere,
  dirtyIds,
  editElsewhere,
  failOnce,
  failStorage,
  gate,
  ids,
  key,
  makeCurrent,
  newId,
  newKey,
  onServer,
  openSyncedTab,
  openTab,
  read,
  refusals,
  running,
  server,
  setAsideTexts,
  textOnServer,
  trashElsewhere,
  until,
  untilClean,
  userId,
  writtenElsewhere,
} from "./testSetup";

vi.mock("../localForage", () => import("./memoryStorage"));

describe("pulling", () => {
  it("pulls 250 entries and marks them clean", async () => {
    const texts = Array.from({ length: 250 }, (_, i) => `entry ${i}`);
    const written = await onServer(...texts);
    const { db } = await openSyncedTab();

    const entries = await db.entries.find().exec();
    expect(entries.map(({ id }) => id).sort()).toEqual(written.sort());
    expect(entries.every(({ dirty }) => dirty === false)).toBe(true);
  });

  it("goes on after a page of exactly 100 entries", async () => {
    await onServer(...Array.from({ length: 100 }, (_, i) => `entry ${i}`));
    const tab = await openSyncedTab();
    expect(await tab.db.entries.find().exec()).toHaveLength(100);

    const [id] = await onServer("one more");
    server.signal();
    await until(async () => expect(await tab.find(id)).toBeDefined());
  });

  it("goes on after a page that is smaller than it asked for", async () => {
    server.maxPage = 7;
    await onServer(...Array.from({ length: 120 }, (_, i) => `entry ${i}`));
    const tab = await openSyncedTab();
    expect(await tab.db.entries.find().exec()).toHaveLength(120);
  });

  it("gets everything again after the server's database was restored", async () => {
    const [edited, untouched] = await onServer("in the backup", "untouched");
    const restore = server.backUp();
    const tab = await openSyncedTab();
    await tab.edit(edited, "since the backup");
    await untilClean(tab.db);
    await onServer("only on this device");
    server.signal();
    await until(async () =>
      expect(await tab.db.entries.find().exec()).toHaveLength(3)
    );

    restore();
    // Its number is one that this device has already passed.
    const [id] = await onServer("since the restore");
    server.signal();
    await until(async () => expect(await tab.find(id)).toBeDefined());
    expect(await read(await tab.find(edited))).toBe("in the backup");
    expect(await read(await tab.find(untouched))).toBe("untouched");
    // Nothing else has it any more.
    expect(await setAsideTexts(tab.db)).toEqual(["since the backup"]);
  });

  it("removes an entry that was deleted elsewhere", async () => {
    const [id] = await onServer("gone soon");
    const tab = await openSyncedTab();
    deleteElsewhere(id);
    await until(async () => expect(await tab.find(id)).toBeUndefined());
  });

  it("ignores a pull that finishes after stop()", async () => {
    await onServer("late");
    const tab = await openTab();
    const { wait, open, reached } = gate();
    tab.connection.beforePull = wait;
    const { stop } = tab.sync();
    await reached;

    await stop();
    open();
    // A turn of the event loop for whatever would still be done with the reply.
    await new Promise((resolve) => setImmediate(resolve));
    expect(await tab.db.entries.find().exec()).toEqual([]);

    // The next one gets it.
    tab.connection.beforePull = undefined;
    await tab.sync().firstPull;
    expect(await tab.db.entries.find().exec()).toHaveLength(1);
  });

  it("doesn't put an older version back over one pushed while a page is handled", async () => {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    const texts: string[] = [];
    const subscription = tab.db.entries.$.subscribe(({ documentData }) =>
      texts.push(documentData.contentId)
    );
    const { contentId: older } = server.entries.get(id)!;
    const { findByIds } = tab.db.entries;
    const handling = gate();
    vi.spyOn(tab.db.entries, "findByIds").mockImplementationOnce(((
      ids: string[]
    ) => {
      const query = findByIds.call(tab.db.entries, ids);
      const exec = query.exec.bind(query);
      vi.spyOn(query, "exec").mockImplementationOnce((async () => {
        await handling.wait();
        return exec();
      }) as typeof query.exec);
      return query;
    }) as typeof findByIds);
    // The same version in a page again, as after an acknowledgement.
    server.write(server.entries.get(id)!);
    server.signal();
    await handling.reached;
    await tab.edit(id, "edited");
    await until(async () => expect(await textOnServer(id)).toBe("edited"));
    await tab.db.requestIdlePromise();
    handling.open();

    await untilClean(tab.db);
    subscription.unsubscribe();
    expect(await read(await tab.find(id))).toBe("edited");
    expect(texts).not.toContain(older);
  });

  it("watches for changes again after losing the connection", async () => {
    const tab = await openSyncedTab();
    tab.connection.offline = true;
    // Ends every device's watch, as losing the connection does.
    server.signal();
    await until(() => expect(tab.on.error).toHaveBeenCalled());

    const [id] = await onServer("written meanwhile");
    tab.connection.offline = false;
    await until(async () => expect(await tab.find(id)).toBeDefined());
    await until(() => expect(tab.on.error).toHaveBeenLastCalledWith(null));
  });
});

// A call that was under way when the connection was lost fails, often only once
// it's back. Waiting then would keep "Syncing" on the screen for no reason.
describe("when the connection returns", () => {
  it.each(["pull", "push", "changes"] as const)(
    "makes a lost call again without waiting: %s",
    async (lost) => {
      const [elsewhere] = await onServer("before");
      const tab = await openTab();
      const { pull, push, changes } = server.connect(tab.connection);
      const api: SyncApi = { pull, push, changes };
      let isLost = true;
      const { firstPull, resync, stop } = startReplication(
        tab.db,
        {
          ...api,
          [lost]: async (...args: [any, any]) => {
            if (isLost) throw new Error("connection lost");
            return api[lost](...args);
          },
        },
        tab.on,
        { retryTime: 60_000 }
      );
      if (lost !== "pull") await firstPull;
      const here = await tab.create("written here");
      await until(() => expect(tab.on.error).toHaveBeenCalled());

      isLost = false;
      resync();
      await until(() => expect(tab.on.error).toHaveBeenLastCalledWith(null));
      await firstPull;
      await untilClean(tab.db);
      expect(await textOnServer(here)).toBe("written here");
      await editElsewhere(elsewhere, "edited elsewhere");
      await until(async () =>
        expect(await read(await tab.find(elsewhere))).toBe("edited elsewhere")
      );
      await stop();
    }
  );
});

describe("pushing", () => {
  it("sends an offline edit when the connection returns, once, and marks it clean", async () => {
    const [id] = await onServer("before");
    const tab = await openSyncedTab();
    tab.connection.offline = true;
    await tab.edit(id, "after");
    expect(await dirtyIds(tab.db)).toEqual([id]);

    tab.connection.offline = false;
    await untilClean(tab.db);
    expect(await textOnServer(id)).toBe("after");
    expect(server.entries.get(id)!.version).toBe(2);
    expect(server.received).toHaveLength(1);
    expect(await read(await tab.find(id))).toBe("after");
    expect(await setAsideTexts(tab.db)).toEqual([]);
    await until(async () =>
      expect(await tab.db.sent.find().exec()).toHaveLength(0)
    );
  });

  it("a lost reply, a restart and another edit cause no conflict and no second entry", async () => {
    const [edited] = await onServer("original");
    await (await openSyncedTab()).shutDown();
    const tab = await openTab();
    tab.connection.losesReplies = true;
    await tab.edit(edited, "first edit");
    const created = await tab.create("first save");
    tab.sync();
    await until(async () => {
      expect(await textOnServer(edited)).toBe("first edit");
      expect(await textOnServer(created)).toBe("first save");
    });
    await tab.shutDown();

    const restarted = await openTab();
    await restarted.edit(edited, "second edit");
    await restarted.edit(created, "second save");
    restarted.sync();
    await untilClean(restarted.db);
    expect(await textOnServer(edited)).toBe("second edit");
    expect(await textOnServer(created)).toBe("second save");
    expect(server.entries.size).toBe(2);
    expect(await setAsideTexts(restarted.db)).toEqual([]);
  });

  it("trashes and deletes an entry while offline", async () => {
    const [id] = await onServer("unwanted");
    const tab = await openSyncedTab();
    tab.connection.offline = true;
    const trashedAt = new Date().toISOString();
    await tab.change(id, { status: "TRASHED", trashedAt });
    await tab.change(id, { status: "DELETED", ciphertext: null, iv: null });
    // Still counted until the server knows.
    expect(await dirtyIds(tab.db)).toEqual([id]);

    tab.connection.offline = false;
    await until(async () => expect(await tab.find(id)).toBeUndefined());
    expect(server.entries.get(id)).toMatchObject({
      status: "DELETED",
      version: 3,
    });
  });

  it("marks an entry clean that was trashed and restored while not syncing", async () => {
    const [id] = await onServer("text");
    await (await openSyncedTab()).shutDown();
    const tab = await openTab();
    await tab.trash(id);
    await tab.restore(id);
    tab.sync();
    await untilClean(tab.db);
    expect(server.entries.get(id)).toMatchObject({
      status: "ACTIVE",
      version: 1,
    });
  });

  it("marks an entry clean that was trashed and restored during another's push", async () => {
    const [id, other] = await onServer("text", "other");
    const tab = await openSyncedTab();
    const reply = gate();
    tab.connection.beforePushReply = reply.wait;
    await tab.edit(other, "edited");
    await reply.reached;
    await tab.trash(id);
    await tab.restore(id);
    reply.open();
    await untilClean(tab.db);
    expect(server.entries.get(id)!.status).toBe("ACTIVE");
  });

  it("sends an edit made during the push of the one before it", async () => {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    const reply = gate();
    tab.connection.beforePushReply = reply.wait;
    await tab.edit(id, "one");
    await reply.reached;
    await tab.edit(id, "two");
    reply.open();
    await untilClean(tab.db);
    expect(await textOnServer(id)).toBe("two");
    expect(await read(await tab.find(id))).toBe("two");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("gives up a push when it stops", async () => {
    const tab = await openTab();
    await tab.create("waiting for the connection");
    const { pull, changes } = server.connect(tab.connection);
    const pushing = gate();
    let signal: AbortSignal | undefined;
    const { stop } = startReplication(
      tab.db,
      {
        pull,
        changes,
        push(_input, options) {
          signal = options?.signal;
          return pushing.wait() as Promise<never>;
        },
      },
      tab.on
    );
    await pushing.reached;
    expect(signal!.aborted).toBe(false);
    await stop();
    expect(signal!.aborted).toBe(true);
  });

  it("forgets the versions that another tab sent before this one took over", async () => {
    const [id] = await onServer("original");
    await (await openSyncedTab()).shutDown();
    const tab = await openTab();
    const leading = gate();
    vi.spyOn(tab.db, "waitForLeadership").mockImplementation(async () => {
      await leading.wait();
      return true;
    });
    tab.sync();
    await leading.reached;
    await tab.db.requestIdlePromise();
    await tab.db.sent.insert({ id: `${id}:sent:ACTIVE` });
    await editElsewhere(id, "theirs");
    leading.open();
    await until(async () =>
      expect(await read(await tab.find(id))).toBe("theirs")
    );
    await until(async () =>
      expect(await tab.db.sent.find().exec()).toEqual([])
    );
  });

  it("sends a batch of over 32 MB in parts", async () => {
    const tab = await openTab();
    const text = "x".repeat(9_000_000);
    const created = [
      await tab.create(text),
      await tab.create(text),
      await tab.create(text),
    ];
    tab.sync();
    // Image builds run this too, on machines that are busy.
    await vi.waitFor(
      async () => expect(await dirtyIds(tab.db)).toEqual([]),
      { interval: 50, timeout: 50_000 }
    );
    expect(server.pushes).toEqual([created.slice(0, 2), created.slice(2)]);
  }, 60_000);

  it("reports an error it can't attribute, retries, and reports the end of it", async () => {
    const tab = await openSyncedTab();
    const failure = new ORPCError("INTERNAL_SERVER_ERROR");
    tab.connection.pushError = failure;
    const id = await tab.create("patience");
    await until(() => expect(tab.on.error).toHaveBeenCalledWith(failure));
    expect(await dirtyIds(tab.db)).toEqual([id]);
    expect(await refusals(tab.db)).toEqual([]);

    tab.connection.pushError = undefined;
    await untilClean(tab.db);
    expect(tab.on.error).toHaveBeenLastCalledWith(null);
  });

  it("stores no plaintext", async () => {
    // Reading the large entries of other tests can take seconds.
    const existing = (await indexedDB.databases()).map(({ name }) => name);
    const tab = await openSyncedTab();
    const id = await tab.create("secret words");
    await untilClean(tab.db);
    await editElsewhere(id, "secret words, elsewhere");
    tab.connection.offline = true;
    await tab.edit(id, "secret words, here");
    tab.connection.offline = false;
    await until(async () =>
      expect(await setAsideTexts(tab.db)).toHaveLength(1)
    );

    const stored = await dumpIndexedDb({ except: existing });
    expect(stored).toContain(id);
    expect(stored).not.toContain("secret words");
    expect(JSON.stringify(server.received)).not.toContain("secret words");
  });
});

describe("conflicts", () => {
  /** Edits an entry here and does something to it elsewhere, both unseen. */
  async function editedInBoth(elsewhere: (id: string) => unknown) {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    await tab.shutDown();
    const restarted = await openTab();
    await restarted.edit(id, "mine");
    await elsewhere(id);
    return { id, tab: restarted };
  }

  it("sets my version aside when both devices changed the text", async () => {
    const { id, tab } = await editedInBoth((id) => editElsewhere(id, "theirs"));
    tab.sync();
    await until(async () => {
      expect(await read(await tab.find(id))).toBe("theirs");
      expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
    });
    expect((await tab.find(id))!.dirty).toBe(false);
    expect(await textOnServer(id)).toBe("theirs");
    expect((await tab.db.setAside.findOne().exec())!.toJSON()).toMatchObject({
      entryId: id,
      reason: "edited",
    });
  });

  it("doesn't bring back an entry deleted elsewhere, and sets my edit of it aside", async () => {
    const { id, tab } = await editedInBoth(deleteElsewhere);
    tab.sync();
    await until(async () => {
      expect(await tab.find(id)).toBeUndefined();
      expect(await setAsideTexts(tab.db)).toEqual(["mine"]);
    });
    expect(server.entries.get(id)!.status).toBe("DELETED");
    expect((await tab.db.setAside.findOne().exec())!.reason).toBe("deleted");
  });

  it("sets my latest version aside if I edit during the reply about a conflict", async () => {
    const { id, tab } = await editedInBoth((id) => editElsewhere(id, "theirs"));
    const reply = gate();
    tab.connection.beforePushReply = reply.wait;
    tab.sync();
    await reply.reached;
    await tab.edit(id, "mine, later");
    reply.open();
    await untilClean(tab.db);
    expect(await read(await tab.find(id))).toBe("theirs");
    expect(await textOnServer(id)).toBe("theirs");
    expect(await setAsideTexts(tab.db)).toContain("mine, later");
  });

  it("keeps my edit and the trash if a lost reply, a trash elsewhere and the edit come together", async () => {
    const [id] = await onServer("original");
    await (await openSyncedTab()).shutDown();
    const tab = await openTab();
    tab.connection.losesReplies = true;
    await tab.edit(id, "one");
    tab.sync();
    await until(async () => expect(await textOnServer(id)).toBe("one"));
    await tab.shutDown();

    trashElsewhere(id);
    const restarted = await openTab();
    await restarted.edit(id, "two");
    restarted.sync();
    await untilClean(restarted.db);
    expect(await textOnServer(id)).toBe("two");
    expect(server.entries.get(id)!.status).toBe("TRASHED");
    expect(await read(await restarted.find(id))).toBe("two");
    expect(await setAsideTexts(restarted.db)).toEqual([]);
  });

  it("deletes an entry that was edited elsewhere", async () => {
    const [id] = await onServer("original");
    await (await openSyncedTab()).shutDown();
    const tab = await openTab();
    await tab.trash(id);
    await tab.change(id, { status: "DELETED", ciphertext: null, iv: null });
    await editElsewhere(id, "theirs");
    tab.sync();
    await until(async () => expect(await tab.find(id)).toBeUndefined());
    expect(server.entries.get(id)!.status).toBe("DELETED");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("trashes an entry that was edited elsewhere, with the new text", async () => {
    const [id] = await onServer("original");
    await (await openSyncedTab()).shutDown();
    const tab = await openTab();
    await tab.trash(id);
    await editElsewhere(id, "theirs");
    tab.sync();
    await untilClean(tab.db);
    expect(server.entries.get(id)!.status).toBe("TRASHED");
    expect(await textOnServer(id)).toBe("theirs");
    expect(await tab.find(id)).toMatchObject({ status: "TRASHED" });
    expect(await read(await tab.find(id))).toBe("theirs");
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("sends my edit of an entry that was trashed elsewhere, and leaves it in the trash", async () => {
    const { id, tab } = await editedInBoth(trashElsewhere);
    tab.sync();
    await untilClean(tab.db);
    expect(server.entries.get(id)!.status).toBe("TRASHED");
    expect(await textOnServer(id)).toBe("mine");
    expect(await tab.find(id)).toMatchObject({ status: "TRASHED" });
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("loses nothing if the tab closes between setting aside and accepting the server's version", async () => {
    const { id, tab } = await editedInBoth((id) => editElsewhere(id, "theirs"));
    const { bulkWrite } = RxStorageInstanceDexie.prototype;
    const closing = vi
      .spyOn(RxStorageInstanceDexie.prototype, "bulkWrite")
      .mockImplementation(function (this: any, rows, context) {
        if (context === "replication-up-write-conflict") {
          return Promise.reject(new Error("The tab closed"));
        }
        return bulkWrite.call(this, rows, context);
      });
    tab.sync();
    await until(async () =>
      expect(await setAsideTexts(tab.db)).toEqual(["mine"])
    );
    await tab.shutDown();
    closing.mockRestore();

    const restarted = await openTab();
    expect(await read(await restarted.find(id))).toBe("mine");
    restarted.sync();
    await untilClean(restarted.db);
    expect(await read(await restarted.find(id))).toBe("theirs");
    expect(await setAsideTexts(restarted.db)).toEqual(["mine"]);
  });

  it("doesn't take an entry that was being stored as the tab closed for an edit", async () => {
    const [id] = await onServer("original");
    const tab = await openTab();
    const { bulkWrite } = RxStorageInstanceDexie.prototype;
    const closing = vi
      .spyOn(RxStorageInstanceDexie.prototype, "bulkWrite")
      .mockImplementation(function (this: any, rows, context) {
        return context === "replication-down-write-meta"
          ? Promise.reject(new Error("The tab closed"))
          : bulkWrite.call(this, rows, context);
      });
    tab.sync();
    await until(async () => expect(await tab.find(id)).toBeDefined());
    await tab.shutDown();
    closing.mockRestore();

    await editElsewhere(id, "theirs");
    const restarted = await openSyncedTab();
    await until(async () =>
      expect(await read(await restarted.find(id))).toBe("theirs")
    );
    expect(await setAsideTexts(restarted.db)).toEqual([]);
    expect(server.pushes).toEqual([]);
  });
});

describe("refused entries", () => {
  /** A synced entry with an edit that is too large, and that was refused. */
  async function withRefusedEdit() {
    const [id] = await onServer("small");
    const tab = await openSyncedTab();
    server.maxCiphertextBytes = 1000;
    await tab.edit(id, "large".repeat(1000));
    await until(async () =>
      expect(await refusals(tab.db)).toMatchObject([
        { id, reason: "TOO_LARGE" },
      ])
    );
    return { id, tab };
  }

  it("don't block others, stay dirty, and sync without a copy once edited to fit", async () => {
    const [large, small] = await onServer("large", "small");
    const tab = await openSyncedTab();
    await tab.shutDown();
    server.maxCiphertextBytes = 1000;
    const restarted = await openTab();
    await restarted.edit(large, "large".repeat(1000));
    await restarted.edit(small, "small edit");
    restarted.sync();
    await until(async () => {
      expect(await textOnServer(small)).toBe("small edit");
      expect(await dirtyIds(restarted.db)).toEqual([large]);
    });
    expect(await textOnServer(large)).toBe("large");
    const pushes = server.pushes.length;

    // Not retried by another entry's edit, or by a restart.
    await restarted.edit(small, "small again");
    await until(async () =>
      expect(await dirtyIds(restarted.db)).toEqual([large])
    );
    await restarted.shutDown();
    const again = await openSyncedTab();
    expect(server.pushes.slice(pushes)).toEqual([[small]]);

    await again.edit(large, "now it fits");
    await untilClean(again.db);
    expect(await textOnServer(large)).toBe("now it fits");
    expect(await setAsideTexts(again.db)).toEqual([]);
    expect(await refusals(again.db)).toEqual([]);
  });

  it("are refused on the device if no server would take them", async () => {
    const tab = await openTab();
    const large = await tab.create("x".repeat(17 * 1024 * 1024));
    const small = await tab.create("small");
    tab.sync();
    await until(async () => expect(await textOnServer(small)).toBe("small"));
    expect(await refusals(tab.db)).toMatchObject([
      { id: large, reason: "TOO_LARGE", base: null },
    ]);
    expect(server.pushes).toEqual([[small]]);
  });

  it("are told apart by their position when the server names no id", async () => {
    const tab = await openTab();
    const valid = await tab.create("valid");
    const invalid = await tab.create("invalid", { createdAt: "yesterday" });
    const missing = await tab.create("not yours");
    server.notYours.add(missing);
    tab.sync();
    await until(async () => expect(await textOnServer(valid)).toBe("valid"));
    expect(await refusals(tab.db)).toMatchObject([
      { id: invalid, reason: "BAD_REQUEST" },
      { id: missing, reason: "NOT_FOUND" },
    ]);
    await until(async () =>
      expect(await dirtyIds(tab.db)).toEqual([invalid, missing])
    );
  });

  it("aren't overwritten when the server's version comes again", async () => {
    const { id, tab } = await withRefusedEdit();
    // As a password change or an acknowledgement does.
    server.write(server.entries.get(id)!);
    const [other] = await onServer("pulled after it");
    server.signal();
    await until(async () => expect(await tab.find(other)).toBeDefined());

    expect(await read(await tab.find(id))).toBe("large".repeat(1000));
    expect(await dirtyIds(tab.db)).toEqual([id]);
    expect(await setAsideTexts(tab.db)).toEqual([]);
  });

  it("are set aside when the text changes elsewhere", async () => {
    const { id, tab } = await withRefusedEdit();
    await editElsewhere(id, "theirs");
    await until(async () =>
      expect(await read(await tab.find(id))).toBe("theirs")
    );
    expect(await setAsideTexts(tab.db)).toEqual(["large".repeat(1000)]);
    await untilClean(tab.db);
    await until(async () => expect(await refusals(tab.db)).toEqual([]));

    // From here on it's an ordinary entry.
    await editElsewhere(id, "theirs again");
    await until(async () =>
      expect(await read(await tab.find(id))).toBe("theirs again")
    );
  });

  it("give way to the server's version once the user discards their text", async () => {
    const { id, tab } = await withRefusedEdit();
    const entry = (await tab.find(id))!;
    // As when the edit was skipped before its earlier password was entered.
    await setAside(tab.db, entry, "locked");
    await markDiscarded(tab.db, `${id}:${entry.contentId}`);
    await tab.stop();
    tab.sync();
    await untilClean(tab.db);
    expect(await read(await tab.find(id))).toBe("small");
    expect(await textOnServer(id)).toBe("small");
    await until(async () => expect(await refusals(tab.db)).toEqual([]));
  });

  it("are tried once more after an answer that doesn't help", async () => {
    const { id, tab } = await withRefusedEdit();
    const refusal = await tab.db.refused.findOne(id).exec();
    await refusal!.incrementalPatch({ isAnswered: true });
    const pushes = server.pushes.length;
    await tab.stop();
    tab.sync();
    await until(async () =>
      expect((await refusals(tab.db))[0].isAnswered).toBeUndefined()
    );
    await tab.stop();
    const again = tab.sync();
    await again.firstPull;
    expect(server.pushes).toHaveLength(pushes + 1);
    expect(await dirtyIds(tab.db)).toEqual([id]);
  });

  it("are set aside when the entry is deleted elsewhere", async () => {
    const { id, tab } = await withRefusedEdit();
    deleteElsewhere(id);
    await until(async () => expect(await tab.find(id)).toBeUndefined());
    expect(await setAsideTexts(tab.db)).toEqual(["large".repeat(1000)]);
    expect(server.entries.get(id)!.status).toBe("DELETED");
  });
});

describe("keys", () => {
  /** Changes the password elsewhere. This device still has only the old key. */
  async function changePasswordElsewhere() {
    const next = await newKey("new password");
    await server.changePassword(key.key, next.key, next.salt);
    return next;
  }

  it("stops and reports a stale key, and the edits are still there after a restart", async () => {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    tab.connection.offline = true;
    await tab.edit(id, "with the old key");
    await changePasswordElsewhere();
    tab.connection.offline = false;
    await until(() => expect(tab.on.staleKey).toHaveBeenCalledOnce());
    const pushes = server.pushes.length;
    await tab.shutDown();

    const restarted = await openTab();
    expect(await read(await restarted.find(id))).toBe("with the old key");
    expect(await dirtyIds(restarted.db)).toEqual([id]);
    expect(server.pushes).toHaveLength(pushes);
    expect(
      await Promise.resolve(textOnServer(id)).catch(() => "unreadable")
    ).toBe("unreadable");
  });

  it("stores nothing of a pull with a new key, and pulls it again once it has the key", async () => {
    const written = await onServer("one", "two");
    const tab = await openSyncedTab();
    const oldSalt = key.salt;
    const next = await changePasswordElsewhere();
    await until(() => expect(tab.on.staleKey).toHaveBeenCalledOnce());
    for (const id of written) {
      expect((await tab.find(id))!.salt).toBe(oldSalt);
    }

    await makeCurrent(next);
    tab.sync();
    await until(async () => {
      for (const id of written) {
        expect((await tab.find(id))!.salt).toBe(next.salt);
      }
    });
    expect(tab.on.staleKey).toHaveBeenCalledOnce();
  });

  // Signing in replaces the session that all tabs share, and a tab that
  // reconnects then gets the new account's entries.
  it.each([{ hasPassword: true }, { hasPassword: false }])(
    "stores nothing of another account, and misses nothing of its own afterwards ($hasPassword)",
    async ({ hasPassword }) => {
      const [first] = await onServer("mine");
      const other = await newKey("another password");
      const others = new FakeServer(other.salt);
      if (!hasPassword) others.salt = null;
      for (let i = 0; i < 45; i++) {
        others.write({ ...(await writtenElsewhere("theirs")), id: newId() });
      }

      const tab = await openTab();
      let current = server;
      const api = {
        pull: (...args) => current.connect({}).pull(...args),
        push: (...args) => current.connect({}).push(...args),
        changes: (...args) => server.connect({}).changes(...args),
      } as SyncApi;
      const start = () =>
        startReplication(tab.db, api, tab.on, { retryTime: 10 });
      const replication = start();
      running.push({ shutDown: () => replication.stop() });
      await replication.firstPull;

      current = others;
      replication.resync();
      await until(() => expect(tab.on.staleKey).toHaveBeenCalledOnce());
      expect((await tab.db.entries.find().exec()).map(({ id }) => id)).toEqual([
        first,
      ]);

      current = server;
      const [second] = await onServer("mine, written meanwhile");
      const again = start();
      running.push({ shutDown: () => again.stop() });
      await again.firstPull;
      expect(await read(await tab.find(second))).toBe(
        "mine, written meanwhile"
      );
      expect(await tab.db.entries.count().exec()).toBe(2);
    }
  );

  it.each([{ losesReplies: false }, { losesReplies: true }])(
    "re-encrypts edits made with the old key as it sends them, without a conflict ($losesReplies)",
    async ({ losesReplies }) => {
      const [id] = await onServer("original");
      const tab = await openSyncedTab();
      tab.connection.offline = true;
      await tab.edit(id, "with the old key");
      const created = await tab.create("new, with the old key");
      const next = await changePasswordElsewhere();
      tab.connection.offline = false;
      await until(() => expect(tab.on.staleKey).toHaveBeenCalled());

      await makeCurrent(next);
      tab.connection.losesReplies = losesReplies;
      tab.sync();
      await until(async () => {
        expect(await textOnServer(id)).toBe("with the old key");
        expect(await textOnServer(created)).toBe("new, with the old key");
      });
      tab.connection.losesReplies = false;
      await untilClean(tab.db);
      expect((await tab.find(id))!.salt).toBe(next.salt);
      expect(await read(await tab.find(id))).toBe("with the old key");
      expect(await setAsideTexts(tab.db)).toEqual([]);
    }
  );

  it("sends a change of status without its text, which may have an unknown key", async () => {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    await tab.shutDown();
    const next = await changePasswordElsewhere();
    keyring.forgetKeys();
    cryptoItems.clear();
    await makeCurrent(next);

    const restarted = await openTab();
    const trashedAt = new Date().toISOString();
    await restarted.change(id, { status: "TRASHED", trashedAt });
    restarted.sync();
    await untilClean(restarted.db);
    expect(server.entries.get(id)!.status).toBe("TRASHED");
    expect(await textOnServer(id)).toBe("original");
    expect(server.received.at(-1)!.entry).toMatchObject({
      ciphertext: null,
      iv: null,
      salt: next.salt,
    });
  });

  it("an entry with an unknown key doesn't block others, and syncs once its key is known", async () => {
    const [locked, other] = await onServer("original", "other");
    const tab = await openSyncedTab();
    tab.connection.offline = true;
    await tab.edit(locked, "locked edit");
    const next = await changePasswordElsewhere();
    await tab.shutDown();
    keyring.forgetKeys();
    cryptoItems.clear();
    await makeCurrent(next);

    const restarted = await openTab();
    await restarted.edit(other, "other edit");
    restarted.sync();
    await until(async () => {
      expect(await textOnServer(other)).toBe("other edit");
      expect(await dirtyIds(restarted.db)).toEqual([locked]);
    });
    expect(await refusals(restarted.db)).toMatchObject([
      { id: locked, reason: "UNKNOWN_KEY" },
    ]);
    expect(server.received.map(({ entry }) => entry.id)).not.toContain(locked);

    // The user enters the earlier password, and syncing starts again.
    const {
      ciphertext,
      iv,
      salt: earlierSalt,
    } = (await restarted.find(locked))!;
    const sample = { ciphertext: ciphertext!, iv: iv! };
    await restarted.shutDown();
    await keyring.addPreviousPassword({
      password: "password",
      salt: earlierSalt,
      samples: [sample],
    });
    const unlocked = await openTab();
    unlocked.sync();
    await untilClean(unlocked.db);
    expect(await textOnServer(locked)).toBe("locked edit");
    expect(await setAsideTexts(unlocked.db)).toEqual([]);
    expect(await refusals(unlocked.db)).toEqual([]);
  });
});

describe("a pull and a push at the same time", () => {
  it("marks an entry clean though it's pulled before the reply to its push", async () => {
    const [id] = await onServer("original");
    await (await openSyncedTab()).shutDown();
    await onServer(...Array.from({ length: 20 }, (_, i) => `entry ${i}`));

    const tab = await openTab();
    const secondPage = gate();
    const reply = gate();
    tab.connection.beforePull = ({ after }) =>
      after === 21 && secondPage.wait();
    tab.connection.beforePushReply = reply.wait;
    tab.sync();
    await secondPage.reached;
    await tab.edit(id, "edited");
    await reply.reached;
    // The rest of the pull has the edit, whose push has had no reply.
    secondPage.open();
    await until(() => expect(tab.pullsAfter(21)).toBeGreaterThan(0));
    reply.open();

    await untilClean(tab.db);
    expect(await read(await tab.find(id))).toBe("edited");
  });

  it("doesn't pull over and over while a push that it couldn't note is repeated", async () => {
    const tab = await openTab();
    const { pull, push } = server.connect(tab.connection);
    const pulling = gate();
    const replies = [gate(), gate(), gate()];
    let pulls = 0;
    let pushes = 0;
    const noted: string[] = [];
    failStorage("bulkWrite", (_collection, _rows, context) => {
      if (context !== "replication-up-write-meta") return false;
      noted.push(context);
      return noted.length === 2;
    });

    await tab.create("first");
    const { stop } = startReplication(
      tab.db,
      {
        async pull(input, options) {
          await pulling.wait();
          // So that the test fails instead of never ending.
          if (++pulls > 20) return new Promise<never>(() => {});
          return pull(input, options);
        },
        async push(input, options) {
          const reply = replies[pushes++];
          const result = await push(input, options);
          await reply?.wait();
          return result;
        },
        // No changes, which would have RxDB say that it's pushing.
        changes: () => new Promise<never>(() => {}),
      },
      tab.on,
      { retryTime: 10 }
    );
    await replies[0].reached;
    await pulling.reached;
    // Each of these has RxDB push once more, though one push sends them all.
    await tab.create("second");
    await tab.create("third");
    replies[0].open();
    await replies[1].reached;
    replies[1].open();
    await replies[2].reached;
    expect(noted).toHaveLength(2);

    pulling.open();
    await until(() => expect(pulls).toBeGreaterThan(0));
    replies[2].open();
    await untilClean(tab.db);
    expect(pulls).toBeLessThan(5);
    await stop();
  });
});

describe("storage that fails", () => {
  const reported = new Error("Storing entries failed: UnknownError");

  /** Checks that both directions work, and that stop() does. */
  async function expectItSyncs(tab: Awaited<ReturnType<typeof openTab>>) {
    const [remote] = await onServer("remote");
    server.signal();
    const local = await tab.create("local");
    await until(async () => {
      expect(await textOnServer(local)).toBe("local");
      expect(await tab.find(remote)).toBeDefined();
    });
    await untilClean(tab.db);
    await until(() => expect(tab.on.error).toHaveBeenLastCalledWith(null));
    await tab.shutDown();
  }

  const isMeta = (collection: string) =>
    collection.startsWith("rx-replication");
  const isCheckpoint = (direction: string) => (collection: string, ids: any) =>
    isMeta(collection) && ids[0].startsWith(direction);
  it.each([
    {
      what: "looking for changes to send",
      method: "query",
      matches: (collection: string) => collection === "entries",
    },
    {
      what: "reading how far it has pushed",
      method: "findDocumentsById",
      matches: isCheckpoint("up"),
    },
    {
      what: "reading how far it has pulled",
      method: "findDocumentsById",
      matches: isCheckpoint("down"),
    },
    {
      what: "writing how far it has come",
      method: "bulkWrite",
      matches: (_collection: string, _rows: any, context: string) =>
        context === "replication-set-checkpoint",
    },
  ] as const)(
    "syncs on after one failure while $what",
    async ({ method, matches }) => {
      const [id] = await onServer("original");
      const tab = await openSyncedTab();
      await tab.db.requestIdlePromise();
      const failure = failOnce(method, matches);
      await editElsewhere(id, "theirs");
      await until(() => expect(failure.hasFailed()).toBe(true));
      await until(() => expect(tab.on.error).toHaveBeenCalledWith(reported));
      await expectItSyncs(tab);
      expect(await read(server.entries.get(id))).toBe("theirs");
    }
  );

  it("gives up a push that is under way when it has to start again", async () => {
    const tab = await openTab();
    // Sent in two batches.
    for (let i = 0; i < 30; i++) await tab.create(`entry ${i}`);
    const reply = gate();
    tab.connection.beforePushReply = () => {
      tab.connection.beforePushReply = undefined;
      return reply.wait();
    };
    // Reading the second batch fails once the first one is on its way.
    const { query } = RxStorageInstanceDexie.prototype;
    let batches = 0;
    vi.spyOn(RxStorageInstanceDexie.prototype, "query").mockImplementation(
      async function (this: any, ...args) {
        if (this.collectionName === "entries" && ++batches === 2) {
          await reply.reached;
          throw new DOMException("Lost", "UnknownError");
        }
        return query.apply(this, args);
      }
    );
    tab.sync();
    await until(() => expect(tab.on.error).toHaveBeenCalledWith(reported));
    // The first push never gets its reply.
    await untilClean(tab.db);
    expect(server.entries.size).toBe(30);
    expect([...server.entries.values()].every((e) => e.version === 1)).toBe(
      true
    );
    expect(await setAsideTexts(tab.db)).toEqual([]);
    reply.open();
  });

  it.each([
    {
      what: "noting what it sends",
      method: "bulkWrite",
      matches: (collection: string) => collection === "sent",
    },
    {
      what: "handling a page",
      method: "findDocumentsById",
      matches: (collection: string, ids: any) =>
        isMeta(collection) && !/^(up|down)/.test(ids[0]),
    },
  ] as const)(
    "reports a failure while $what like any other",
    async ({ method, matches }) => {
      const [id] = await onServer("original");
      const tab = await openSyncedTab();
      await tab.db.requestIdlePromise();
      const failure = failOnce(method, matches);
      if (method === "bulkWrite") await tab.create("local");
      else await editElsewhere(id, "theirs");
      await until(() => expect(failure.hasFailed()).toBe(true));
      await until(() => expect(tab.on.error).toHaveBeenCalled());
      expect(tab.on.error.mock.calls[0]).toEqual([reported]);
      await expectItSyncs(tab);
    }
  );

  // RxDB then still takes the server's version to be the one that was pushed.
  it("sends a later change if it failed to note that an entry is synced", async () => {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    const failure = failOnce(
      "bulkWrite",
      (_collection, _rows, context) => context === "replication-down-write-meta"
    );
    await tab.edit(id, "edited");
    await until(() => expect(failure.hasFailed()).toBe(true));
    await untilClean(tab.db);
    await until(() => expect(tab.on.error).toHaveBeenLastCalledWith(null));

    // To the status it already has, as when a trash is undone at once.
    await tab.restore(id);
    await untilClean(tab.db);
    expect(await textOnServer(id)).toBe("edited");
  });

  it("still stops, and reports a stale key, after one failure", async () => {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    const next = await newKey("new password");
    failOnce("findDocumentsById", isCheckpoint("down"));
    await editElsewhere(id, "edited");
    await until(() => expect(tab.on.error).toHaveBeenCalledWith(reported));
    await server.changePassword(key.key, next.key, next.salt);
    await until(() => expect(tab.on.staleKey).toHaveBeenCalledOnce());
    expect((await tab.find(id))!.salt).toBe(key.salt);
  });

  it.each(["sent", "refused"])(
    "starts after one failure to read `%s`",
    async (name) => {
      const tab = await openTab();
      failOnce("query", (collection) => collection === name);
      tab.sync();
      await until(() => expect(tab.on.error).toHaveBeenCalledWith(reported));
      await expectItSyncs(tab);
    }
  );

  it("waits longer after each failure", async () => {
    const tab = await openTab();
    let failures = 0;
    failStorage("query", (name) => name === "refused" && ++failures <= 3);
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    await tab.sync().firstPull;
    const waits = timeouts.mock.calls.map(([, time]) => time);
    expect(waits.filter((time) => [10, 20, 40].includes(time!))).toEqual([
      10, 20, 40,
    ]);
  });

  // The note has the whole text, so there can be no room for it.
  it("pushes less and less often while it can't note what was pushed", async () => {
    const [id] = await onServer("original");
    const tab = await openSyncedTab();
    await tab.db.requestIdlePromise();
    let isFull = true;
    let failures = 0;
    failStorage("bulkWrite", (_collection, _rows, context) => {
      if (!isFull || context !== "replication-up-write-meta") return false;
      failures++;
      return true;
    });
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    server.pushes = [];
    await tab.edit(id, "edited");
    // One for each start, though RxDB can try to note it more than once.
    await until(() => expect(server.pushes).toHaveLength(6));
    const waits = timeouts.mock.calls.map(([, time]) => time!);
    const longer = [20, 40, 80, 160];
    expect(waits.filter((time) => longer.includes(time))).toEqual(longer);
    expect(tab.on.error).toHaveBeenCalledWith(reported);
    expect(tab.on.error).not.toHaveBeenCalledWith(null);

    // Nobody signals this one while it waits.
    const created = await tab.create("meanwhile");
    const [remote] = await onServer("remote");
    isFull = false;
    await untilClean(tab.db);
    await until(() => expect(tab.on.error).toHaveBeenLastCalledWith(null));
    expect(await textOnServer(id)).toBe("edited");
    expect(await textOnServer(created)).toBe("meanwhile");
    expect(await tab.find(remote)).toBeDefined();
    expect(await setAsideTexts(tab.db)).toEqual([]);
    // From now on a failure is the first one again.
    timeouts.mockClear();
    failures = 0;
    isFull = true;
    await tab.edit(id, "again");
    await until(() => expect(failures).toBeGreaterThan(0));
    isFull = false;
    await untilClean(tab.db);
    const again = timeouts.mock.calls.map(([, time]) => time!);
    expect(again.filter((time) => [320, 640].includes(time))).toEqual([]);
  });

  /** Makes noting that these entries were pushed fail, and counts how often. */
  function failToNote(...ids: string[]) {
    const state = { isFull: true, failures: 0 };
    failStorage("bulkWrite", (_collection, rows, context) => {
      if (!state.isFull || context !== "replication-up-write-meta") return false;
      const names = rows.map(({ document }: any) => document.itemId);
      if (!ids.some((id) => names.includes(id))) return false;
      state.failures++;
      return true;
    });
    return state;
  }

  it("sends every edit though some can't be noted", async () => {
    const tab = await openTab();
    const all: string[] = [];
    for (let i = 0; i < 65; i++) all.push(await tab.create(`entry ${i}`));
    const storage = failToNote(all[3], all[50]);
    const { stop } = tab.sync();
    await until(() => expect(server.entries.size).toBe(65));
    await until(() => expect(storage.failures).toBeGreaterThan(5));
    expect(tab.on.error).not.toHaveBeenCalledWith(null);

    storage.isFull = false;
    await untilClean(tab.db);
    await until(() => expect(tab.on.error).toHaveBeenLastCalledWith(null));
    expect(await setAsideTexts(tab.db)).toEqual([]);
    await stop();
  });

  it("sends every edit though it can't store how far it has come", async () => {
    const tab = await openTab();
    for (let i = 0; i < 65; i++) await tab.create(`entry ${i}`);
    let isFull = true;
    failStorage(
      "bulkWrite",
      (_collection, _rows, context) =>
        isFull && context === "replication-set-checkpoint"
    );
    const { stop } = tab.sync();
    await until(() => expect(server.entries.size).toBe(65));
    expect(server.pushes.flat()).toHaveLength(65);
    expect(tab.on.error).not.toHaveBeenCalledWith(null);

    isFull = false;
    await untilClean(tab.db);
    await until(() => expect(tab.on.error).toHaveBeenLastCalledWith(null));
    await stop();
  });

  it("sends edits that are made while one can't be noted", async () => {
    const tab = await openTab();
    const storage = failToNote(await tab.create("first"));
    const { stop } = tab.sync();
    for (let i = 0; i < 30; i++) {
      await tab.create(`entry ${i}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await until(() => expect(server.entries.size).toBe(31));
    expect(tab.on.error).not.toHaveBeenCalledWith(null);

    storage.isFull = false;
    await untilClean(tab.db);
    expect(await setAsideTexts(tab.db)).toEqual([]);
    await stop();
  });

  it("sends an entry that is trashed and restored after another can't be noted", async () => {
    const tab = await openTab();
    const { firstPull, stop } = tab.sync();
    await firstPull;
    const undone = await tab.create("trashed and restored");
    const unnoted = await tab.create("can't be noted");
    const other = await tab.create("other");
    await untilClean(tab.db);

    const storage = failToNote(unnoted);
    const secondPush = gate();
    let pushes = 0;
    tab.connection.beforePushReply = async () => {
      pushes++;
      // Keeps RxDB busy after the failure.
      if (pushes === 1) await tab.edit(other, "edited");
      if (pushes === 2) await secondPush.wait();
    };
    await tab.edit(unnoted, "edited");
    await secondPush.reached;
    expect(storage.failures).toBeGreaterThan(0);
    await tab.trash(undone);
    await tab.restore(undone);
    storage.isFull = false;
    secondPush.open();

    await untilClean(tab.db);
    expect(server.entries.get(undone)!.status).toBe("ACTIVE");
    await stop();
  });

  it("tries again soon after it's asked to, but not at once", async () => {
    const tab = await openTab();
    failToNote(await tab.create("first"));
    const replication = startReplication(
      tab.db,
      server.connect(tab.connection),
      tab.on,
      { retryTime: 400 }
    );
    // After waiting for 400 and 800 ms, it waits for 1600 ms.
    await until(() => expect(tab.on.error).toHaveBeenCalledTimes(3));
    const pushes = server.pushes.length;
    const askedAt = performance.now();
    const asking = setInterval(replication.resync, 20);
    await until(() => expect(server.pushes.length).toBeGreaterThan(pushes));
    clearInterval(asking);
    const waited = performance.now() - askedAt;
    expect(waited).toBeGreaterThan(300);
    expect(waited).toBeLessThan(1400);
    await replication.stop();
  });

  it("says again that the storage fails when it's asked to sync", async () => {
    const tab = await openTab();
    failToNote(await tab.create("first"));
    const replication = startReplication(
      tab.db,
      server.connect(tab.connection),
      tab.on,
      { retryTime: 5000 }
    );
    await until(() => expect(tab.on.error).toHaveBeenCalledWith(reported));
    tab.on.error.mockClear();
    replication.resync();
    expect(tab.on.error.mock.calls).toEqual([[reported]]);
    await replication.stop();
  });

  it("still sends edits while it can't store what it pulls", async () => {
    const tab = await openTab();
    let isFull = true;
    let failures = 0;
    failStorage("bulkWrite", (collection, rows) => {
      if (!isFull || collection !== "entries") return false;
      if (rows.every(({ document }: any) => document.dirty)) return false;
      failures++;
      return true;
    });
    const [remote] = await onServer("remote");
    const local = await tab.create("local");
    const api = server.connect(tab.connection);
    const { stop } = startReplication(
      tab.db,
      {
        pull: api.pull,
        changes: api.changes,
        // Preparing it takes longer than pulling does.
        async push(input, options) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          options?.signal?.throwIfAborted();
          return api.push(input, options);
        },
      },
      tab.on,
      { retryTime: 10 }
    );
    await until(async () => expect(await textOnServer(local)).toBe("local"));
    await until(() => expect(failures).toBeGreaterThan(1));
    expect(tab.on.error).toHaveBeenLastCalledWith(reported);

    isFull = false;
    await untilClean(tab.db);
    await until(async () => expect(await tab.find(remote)).toBeDefined());
    await stop();
  });

  it("stops while it's still failing to start", async () => {
    const tab = await openTab();
    failStorage("query", (name) => name === "refused");
    const { stop } = tab.sync();
    await until(() => expect(tab.on.error).toHaveBeenCalled());
    await stop();
  });

  it("writes nothing after stop(), though it was just starting", async () => {
    const tab = await openTab();
    for (let i = 0; i < 30; i++) {
      const id = await tab.create(`entry ${i}`);
      await tab.db.refused.insert({
        id,
        reason: "UNKNOWN_KEY",
        base: null,
        server: null,
      });
    }
    let writes = 0;
    let stopped: Promise<void> | undefined;
    // From here and not after polling, which can miss all 30 of the writes.
    const subscription = tab.db.entries.$.subscribe(() => {
      if (++writes === 3) stopped = replication.stop();
    });
    const replication = tab.sync();
    await until(() => expect(stopped).toBeDefined());
    await stopped;
    const writesUntilStopped = writes;
    expect(writes).toBeLessThan(30);
    // Another write takes its turn after any that were under way.
    await tab.create("later");
    await until(() => expect(writes).toBeGreaterThan(writesUntilStopped));
    expect(writes).toBe(writesUntilStopped + 1);
    subscription.unsubscribe();
  });

  it("leaves no page out, and tells when it works again", async () => {
    await onServer(...Array.from({ length: 150 }, (_, i) => `entry ${i}`));
    const { bulkWrite } = RxStorageInstanceDexie.prototype;
    let failed = false;
    vi.spyOn(RxStorageInstanceDexie.prototype, "bulkWrite").mockImplementation(
      function (this: any, rows, context) {
        if (failed || !context.startsWith("replication-downstream")) {
          return bulkWrite.call(this, rows, context);
        }
        failed = true;
        return Promise.reject(new DOMException("Full", "QuotaExceededError"));
      }
    );
    const tab = await openSyncedTab();
    expect(await tab.db.entries.find().exec()).toHaveLength(150);
    expect(tab.on.error.mock.calls).toEqual([
      [new Error("Storing entries failed: QuotaExceededError")],
      [null],
    ]);
  });
});

describe("a database that closes while a call waits for its reply", () => {
  /** A tab whose pull or push, or both, never get a reply. */
  async function waitingTab({ pull = false, push = false }) {
    const tab = await openSyncedTab();
    const pulling = gate();
    const pushing = gate();
    if (pull) {
      tab.connection.beforePull = pulling.wait;
      server.signal();
      await pulling.reached;
    }
    if (push) {
      tab.connection.beforePushReply = pushing.wait;
      await tab.create("waiting");
      await pushing.reached;
    }
    return tab;
  }

  const cases = [
    { what: "closed during a pull", waiting: { pull: true }, end: "close" },
    { what: "closed during a push", waiting: { push: true }, end: "close" },
    {
      what: "removed during both",
      waiting: { pull: true, push: true },
      end: "remove",
    },
  ] as const;

  it.each(cases)("lets stop() resolve afterwards ($what)", async (test) => {
    const tab = await waitingTab(test.waiting);
    await tab.db[test.end]();
    await tab.stop();
    expect(tab.on.error).not.toHaveBeenCalled();
  });

  it.each(cases)("lets a stop() before it resolve ($what)", async (test) => {
    const tab = await waitingTab(test.waiting);
    const stopped = tab.stop();
    await tab.db[test.end]();
    await stopped;
    expect(tab.on.error).not.toHaveBeenCalled();
  });

  it("keeps an edit whose push it gives up", async () => {
    const tab = await openTab();
    tab.connection.offline = true;
    const id = await tab.create("written offline");
    tab.connection.offline = false;
    const { pull, changes } = server.connect(tab.connection);
    const pushing = gate();
    const push = () => pushing.wait() as Promise<never>;
    const { stop } = startReplication(tab.db, { pull, changes, push }, tab.on);
    await pushing.reached;
    await Promise.all([tab.db.close(), stop()]);

    const restarted = await openSyncedTab();
    await untilClean(restarted.db);
    expect(await textOnServer(id)).toBe("written offline");
  });

  it("still reports a stale key", async () => {
    const tab = await openTab();
    await tab.create("with the old key");
    // What RxDB's wait before a retry is like if the database closes during it.
    vi.spyOn(tab.db.entries, "promiseWait").mockReturnValue(
      new Promise(() => {})
    );
    tab.connection.beforePull = gate().wait;
    server.salt = (await newKey("new password")).salt;
    tab.sync();
    await until(() => expect(tab.on.staleKey).toHaveBeenCalledOnce());
  });
});

describe("removeDatabase", () => {
  it("removes everything that was stored for the account", async () => {
    await onServer("original");
    const tab = await openSyncedTab();
    await tab.shutDown();
    await removeDatabase(userId);
    const names = (await indexedDB.databases()).map(({ name }) => name!);
    const own = `rxdb-dexie-journal-${userId}`;
    expect(names.filter((name) => name.startsWith(own))).toEqual([]);
  });
});

/** Everything in the databases, except in those with the given names. */
async function dumpIndexedDb({ except }: { except: (string | undefined)[] }) {
  const result = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const values: unknown[] = [];
  for (const { name } of await indexedDB.databases()) {
    if (except.includes(name)) continue;
    const db = await result(indexedDB.open(name!));
    for (const store of db.objectStoreNames) {
      values.push(
        await result(db.transaction(store).objectStore(store).getAll())
      );
    }
    db.close();
  }
  return JSON.stringify(values);
}
