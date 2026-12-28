import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getJournalCache } from "../journal";
import {
  countUnsynced,
  pauseSyncing,
  startAccount,
  stopAccount,
} from "./account";
import { removeDatabase } from "./database";
import { createObjectId } from "../../utils/objectId";
import { deleteEntryForever, saveEntry, trashEntry } from "./entries";
import type { Connection } from "./fakeServer";
import {
  changePasswordElsewhere,
  deleteElsewhere,
  editElsewhere,
  key,
  makeCurrent,
  newKey,
  onServer,
  server,
  textOnServer,
  until,
  userId,
} from "./testSetup";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  setKey: vi.fn(),
  journalStore: { clear: vi.fn(async () => {}) },
  rpc: {} as { sync: unknown },
  listeners: new Set<(connected: boolean) => void>(),
}));
vi.mock("../localForage", async () => ({
  ...(await import("./memoryStorage")),
  journalStore: mocks.journalStore,
}));
vi.mock("src/services/localForage", async () => ({
  ...(await import("./memoryStorage")),
  journalStore: mocks.journalStore,
}));
vi.mock("src/services/crypto", () => ({ setKey: mocks.setKey }));
vi.mock("src/services/rpc", () => ({
  rpc: mocks.rpc,
  onConnectionChange(listener: (connected: boolean) => void) {
    mocks.listeners.add(listener);
    listener(true);
    return () => mocks.listeners.delete(listener);
  },
}));
vi.mock("src/store", () => ({ store: { dispatch: mocks.dispatch } }));
vi.mock("src/pages/_app", () => ({ queryClient: { setQueryData: vi.fn() } }));
vi.mock("quill", () => ({
  default: class {
    setContents() {
      throw new Error("Not a Delta");
    }
  },
}));

let connection: Connection;

const status = () =>
  mocks.dispatch.mock.calls
    .map(([action]) => action)
    .filter(({ type }) => type === "network/setNetworkStatus")
    .pop()?.payload;
const texts = () =>
  Object.values(getJournalCache().journalsById)
    .map(({ plaintext }) => plaintext)
    .sort();
const untilLoaded = () =>
  until(() => expect(getJournalCache().loaded).toBe(true));
const setConnected = (connected: boolean) => {
  connection.offline = !connected;
  mocks.listeners.forEach((listener) => listener(connected));
};
const write = (plaintext: string, id = createObjectId()) =>
  saveEntry({ id, plaintext, prompt: null, baseContentId: null }).then(
    () => id
  );

beforeEach(() => {
  vi.stubGlobal("document", { createElement: () => ({}) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.dispatch.mockClear();
  mocks.setKey.mockReset().mockResolvedValue(undefined);
  mocks.journalStore.clear.mockClear();
  connection = {};
  mocks.rpc.sync = server.connect(connection);
});

afterEach(stopAccount);

describe("an open account", () => {
  it("lists what is on the server, and what changes there", async () => {
    const [id] = await onServer("one", "two");
    await startAccount(userId);
    await untilLoaded();
    await until(() => expect(texts()).toEqual(["one", "two"]));
    await until(() => expect(status()).toBe("succeeded"));

    await editElsewhere(id, "changed");
    await until(() => expect(texts()).toEqual(["changed", "two"]));
    deleteElsewhere(id);
    await until(() => expect(texts()).toEqual(["two"]));
  });

  it("clears the old cache once everything is on this device, and not before", async () => {
    connection.offline = true;
    await startAccount(userId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mocks.journalStore.clear).not.toHaveBeenCalled();
    expect(getJournalCache().loaded).toBe(false);
  });

  it("clears the old cache after the first pull", async () => {
    await startAccount(userId);
    await until(() =>
      expect(mocks.journalStore.clear).toHaveBeenCalledTimes(1)
    );
  });

  it("is loaded offline if it was once", async () => {
    await onServer("one");
    await startAccount(userId);
    await untilLoaded();
    await until(() => expect(mocks.journalStore.clear).toHaveBeenCalled());
    await stopAccount();
    expect(getJournalCache()).toMatchObject({ loaded: false, journalsById: {} });

    connection.offline = true;
    await startAccount(userId);
    await untilLoaded();
    expect(texts()).toEqual(["one"]);
  });

  it("isn't loaded any more once its database is removed", async () => {
    await startAccount(userId);
    await until(() => expect(mocks.journalStore.clear).toHaveBeenCalled());
    await stopAccount();
    await removeDatabase(userId);

    connection.offline = true;
    await startAccount(userId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(getJournalCache().loaded).toBe(false);
  });

  it("shows whether a change is on its way or only on this device", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));

    setConnected(false);
    await write("offline");
    await until(() => expect(status()).toBe("saved"));
    await until(() => expect(texts()).toEqual(["offline"]));
    expect(await countUnsynced()).toBe(1);

    setConnected(true);
    expect(status()).toBe("pending");
  });

  it("shows that an entry the server refuses isn't synced", async () => {
    server.maxCiphertextBytes = 10;
    await startAccount(userId);
    await write("longer than that");
    await until(() => expect(status()).toBe("failed"));
    expect(await countUnsynced()).toBe(1);
  });

  it("lists an entry as deleted before the server knows", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    const id = await write("text");
    await until(async () => expect(await textOnServer(id)).toBe("text"));
    connection.offline = true;

    await trashEntry(id);
    await until(() =>
      expect(getJournalCache().journalsById[id].status).toBe("TRASHED")
    );
    await deleteEntryForever(id);
    await until(() => expect(getJournalCache().journalsById).toEqual({}));
    expect(await countUnsynced()).toBe(1);
  });
});

describe("closing an account", () => {
  it("ignores a change that arrives after stopAccount()", async () => {
    const [id] = await onServer("one");
    await startAccount(userId);
    await until(() => expect(texts()).toEqual(["one"]));

    const stopping = stopAccount();
    expect(texts()).toEqual([]);
    await editElsewhere(id, "late");
    await stopping;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(getJournalCache()).toMatchObject({ loaded: false, journalsById: {} });
    expect(status()).toBe("idle");
    expect(mocks.listeners.size).toBe(0);
  });

  it("closes one that is still opening", async () => {
    await onServer("one");
    const starting = startAccount(userId);
    await stopAccount();
    await starting;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(texts()).toEqual([]);
  });

  it("doesn't show one account's entries in another", async () => {
    await onServer("one");
    await startAccount(userId);
    await until(() => expect(texts()).toEqual(["one"]));
    connection.offline = true;
    await startAccount(createObjectId());
    expect(texts()).toEqual([]);
  });
});

describe("the key", () => {
  it("is looked for when it's stale, and syncing goes on once it's there", async () => {
    await onServer("one");
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await changePasswordElsewhere(await newKey("new password"));

    await until(() =>
      expect(mocks.setKey).toHaveBeenCalledWith({ isStale: true })
    );
    await makeCurrent(key);
    await startAccount(userId);

    const id = await write("with the new key");
    await until(async () =>
      expect(await textOnServer(id)).toBe("with the new key")
    );
    await until(() => expect(texts()).toEqual(["one", "with the new key"]));
  });

  it("stays quiet about a changed key while syncing is paused", async () => {
    await startAccount(userId);
    await until(() => expect(status()).toBe("succeeded"));
    await pauseSyncing();
    await changePasswordElsewhere(await newKey("new password"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.setKey).not.toHaveBeenCalled();
  });
});
