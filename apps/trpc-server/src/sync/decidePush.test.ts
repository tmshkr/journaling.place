import type { PushRow, SyncEntry } from "common/sync/schemas.ts";
import { describe, expect, it } from "vitest";
import { decidePush } from "./decidePush.ts";

type Version = Pick<SyncEntry, "contentId" | "status">;

const version = (
  status: Version["status"],
  contentId = "first",
): Version => ({ contentId, status });

/** A row in which only what decidePush reads is set. */
function row(
  pushed: Version,
  base: Version | null,
  trashedAt: string | null = null,
) {
  return { entry: { ...pushed, trashedAt }, base } as PushRow;
}

const trashedAt = "2026-01-01T00:00:00.000Z";
const statuses = ["ACTIVE", "TRASHED", "DELETED"] as const;

describe("decidePush", () => {
  it("none, any: insert", () => {
    for (const status of statuses) {
      expect(decidePush(null, row(version(status), null))).toBe("insert");
    }
  });

  it("DELETED, DELETED: acknowledge", () => {
    expect(
      decidePush(
        version("DELETED"),
        row(version("DELETED", "other"), version("TRASHED")),
      ),
    ).toBe("acknowledge");
  });

  it("DELETED, anything else: conflict", () => {
    for (const status of ["ACTIVE", "TRASHED"] as const) {
      expect(
        decidePush(
          version("DELETED"),
          row(version(status), version("DELETED")),
        ),
      ).toBe("conflict");
    }
  });

  it("same contentId and status as the pushed one: acknowledge", () => {
    expect(
      decidePush(
        version("ACTIVE"),
        row(version("ACTIVE"), version("ACTIVE", "older")),
      ),
    ).toBe("acknowledge");
  });

  it("differs from base: conflict", () => {
    const pushed = version("ACTIVE", "mine");
    for (const base of [
      version("ACTIVE", "older"),
      version("TRASHED"),
      null,
    ]) {
      expect(decidePush(version("ACTIVE"), row(pushed, base))).toBe("conflict");
    }
  });

  it("ACTIVE, DELETED with trashedAt: trashThenDelete", () => {
    expect(
      decidePush(
        version("ACTIVE"),
        row(version("DELETED"), version("ACTIVE"), trashedAt),
      ),
    ).toBe("trashThenDelete");
  });

  it("ACTIVE, DELETED without trashedAt: conflict", () => {
    expect(
      decidePush(
        version("ACTIVE"),
        row(version("DELETED"), version("ACTIVE")),
      ),
    ).toBe("conflict");
  });

  it("matches base, any: update", () => {
    for (const current of ["ACTIVE", "TRASHED"] as const) {
      expect(
        decidePush(
          version(current),
          row(version("ACTIVE", "mine"), version(current)),
        ),
      ).toBe("update");
    }
    expect(
      decidePush(
        version("TRASHED"),
        row(version("DELETED"), version("TRASHED")),
      ),
    ).toBe("update");
  });
});
