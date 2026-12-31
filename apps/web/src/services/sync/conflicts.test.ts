import { describe, expect, it } from "vitest";
import { resolveConflict, sameVersion } from "./conflicts";
import type { LocalEntry } from "./database";

const id = "a".repeat(24);

/** The text is named by its contentId, so `text: "base"` is the base's text. */
function entry({
  text,
  ...fields
}: { text: string } & Partial<LocalEntry>): LocalEntry {
  return {
    id,
    contentId: text,
    status: "ACTIVE",
    ciphertext: `ciphertext of ${text}`,
    iv: `iv of ${text}`,
    salt: "salt",
    prompt: null,
    version: 1,
    trashedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    dirty: false,
    ...fields,
  };
}

const base = { contentId: "base", status: "ACTIVE" } as const;
const mineWith = (fields: { text: string } & Partial<LocalEntry>) =>
  entry({ updatedAt: "2026-01-02T00:00:00.000Z", dirty: true, ...fields });
const serverWith = (fields: { text: string } & Partial<LocalEntry>) =>
  entry({ updatedAt: "2026-01-03T00:00:00.000Z", version: 7, ...fields });
const deleted = { status: "DELETED", ciphertext: null, iv: null } as const;
const trashedAt = "2026-01-02T00:00:00.000Z";

describe("resolveConflict", () => {
  it("accepts a deletion, and sets my changed text aside", () => {
    const mine = mineWith({ text: "mine" });
    const server = serverWith({ text: "base", ...deleted });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: server,
      setAside: mine,
    });
  });

  it("accepts a deletion when I only changed the status", () => {
    const mine = mineWith({ text: "base", status: "TRASHED", trashedAt });
    const server = serverWith({ text: "base", ...deleted });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: server,
      setAside: null,
    });
  });

  it("accepts a deletion when I deleted it too", () => {
    const mine = mineWith({ text: "mine", ...deleted, trashedAt });
    const server = serverWith({ text: "base", ...deleted });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: server,
      setAside: null,
    });
  });

  it("keeps my deletion, whatever changed elsewhere", () => {
    const mine = mineWith({ text: "base", ...deleted, trashedAt });
    const server = serverWith({ text: "theirs" });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: { ...mine, version: 7 },
      setAside: null,
    });
  });

  it("says that a deleted entry was trashed, which the server insists on", () => {
    const mine = mineWith({ text: "base", ...deleted, trashedAt: null });
    const { entry } = resolveConflict({
      mine,
      server: serverWith({ text: "base" }),
      base: { contentId: "base", status: "TRASHED" },
      sent: "nothing",
    });
    expect(entry.trashedAt).toBe(mine.updatedAt);
  });

  it("keeps mine over a version that this device sent", () => {
    const mine = mineWith({ text: "mine again" });
    const server = serverWith({ text: "mine" });
    expect(
      resolveConflict({ mine, server, base, sent: "this version" })
    ).toEqual({
      entry: { ...mine, version: 7 },
      setAside: null,
    });
  });

  it("keeps my text when the server's is one that this device sent, now trashed", () => {
    const mine = mineWith({ text: "mine again" });
    const server = serverWith({ text: "mine", status: "TRASHED", trashedAt });
    expect(resolveConflict({ mine, server, base, sent: "this text" })).toEqual({
      entry: { ...mine, status: "TRASHED", trashedAt, version: 7 },
      setAside: null,
    });
  });

  it("sets my text aside if the one that this device sent was deleted", () => {
    const mine = mineWith({ text: "mine again" });
    const server = serverWith({ text: "mine", ...deleted });
    expect(resolveConflict({ mine, server, base, sent: "this text" })).toEqual({
      entry: server,
      setAside: mine,
    });
  });

  it("puts my status on the server's text when I changed only that", () => {
    const mine = mineWith({ text: "base", status: "TRASHED", trashedAt });
    const server = serverWith({ text: "theirs" });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: {
        ...server,
        status: "TRASHED",
        trashedAt,
        updatedAt: mine.updatedAt,
        dirty: true,
      },
      setAside: null,
    });
  });

  it("has nothing left to send when both changed only the status, alike", () => {
    const mine = mineWith({ text: "base", status: "TRASHED", trashedAt });
    const server = serverWith({ text: "theirs", status: "TRASHED" });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: server,
      setAside: null,
    });
  });

  it("keeps my text and takes the status that changed elsewhere", () => {
    const mine = mineWith({ text: "mine" });
    const server = serverWith({ text: "base", status: "TRASHED", trashedAt });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: { ...mine, status: "TRASHED", trashedAt, version: 7 },
      setAside: null,
    });
  });

  it("keeps my text and my status when I changed both", () => {
    const trashed = { contentId: "base", status: "TRASHED" } as const;
    const mine = mineWith({ text: "mine", status: "ACTIVE" });
    const server = serverWith({ text: "base", version: 8, status: "TRASHED" });
    expect(
      resolveConflict({ mine, server, base: trashed, sent: "nothing" })
    ).toEqual({ entry: { ...mine, version: 8 }, setAside: null });
  });

  it("keeps the server's version when both changed the text", () => {
    const mine = mineWith({ text: "mine" });
    const server = serverWith({ text: "theirs" });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: server,
      setAside: mine,
    });
  });

  it("sets nothing aside when the server has the same text", () => {
    const mine = mineWith({ text: "mine" });
    const server = serverWith({ text: "mine", status: "TRASHED", trashedAt });
    expect(resolveConflict({ mine, server, base, sent: "nothing" })).toEqual({
      entry: server,
      setAside: null,
    });
  });

  it("sets mine aside when it isn't known what it was based on", () => {
    const mine = mineWith({ text: "mine" });
    const server = serverWith({ text: "theirs" });
    expect(
      resolveConflict({ mine, server, base: null, sent: "nothing" })
    ).toEqual({ entry: server, setAside: mine });
  });
});

describe("sameVersion", () => {
  const stored = { ...entry({ text: "base" }), _deleted: false };

  it("tells versions apart by their text, status, iv and deletion", () => {
    const same = (other: object) =>
      sameVersion(stored, { ...stored, ...other }, "upstream-check-if-equal");
    expect(same({ version: 2, updatedAt: trashedAt })).toBe(true);
    expect(same({ contentId: "other" })).toBe(false);
    expect(same({ status: "TRASHED" })).toBe(false);
    expect(same({ iv: "other" })).toBe(false);
    expect(same({ _deleted: true })).toBe(false);
  });

  // The change was undone, but the server has to say so for it to be clean.
  it("has something to send if only this device's version is dirty", () => {
    const dirty = { ...stored, dirty: true };
    const context = "upstream-check-if-equal";
    expect(sameVersion(stored, dirty, context)).toBe(false);
    expect(sameVersion(dirty, dirty, context)).toBe(true);
    // It was changed and undone after the dirty one was sent.
    const later = { ...dirty, updatedAt: trashedAt };
    expect(sameVersion(dirty, later, context)).toBe(false);
    expect(sameVersion(dirty, stored, context)).toBe(true);
  });

  it("also compares version and dirty before the server's copy is stored", () => {
    const same = (other: object) =>
      sameVersion(
        stored,
        { ...stored, ...other },
        "downstream-check-if-equal-1"
      );
    expect(same({})).toBe(true);
    expect(same({ version: 2 })).toBe(false);
    expect(same({ dirty: true })).toBe(false);
  });
});
