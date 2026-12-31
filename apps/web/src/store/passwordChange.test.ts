import { describe, expect, it } from "vitest";
import reducer, { noteLostConnection, passwordNotices } from "./passwordChange";

const change = { userId: "user", from: "old", salt: "new" };
const refused = { ...change, salt: "refused", refusal: { reason: "Why" } };
const told = (
  changes: Parameters<typeof passwordNotices>[0]["changes"],
  options: Partial<Parameters<typeof passwordNotices>[0]> = {}
) =>
  passwordNotices({
    changes,
    running: null,
    userId: "user",
    serverSalt: "old",
    ...options,
  }).map(({ status }) => status);

describe("passwordNotices", () => {
  it("goes by the salt that the server has now", () => {
    expect(told([change])).toEqual(["unknown"]);
    expect(told([change], { serverSalt: "new" })).toEqual(["changed"]);
    // Changed elsewhere, before what is stored here has been tidied.
    expect(told([change, refused], { serverSalt: "other" })).toEqual([]);
    expect(told([refused])).toEqual(["unchanged"]);
    expect(told([change, refused], { serverSalt: "new" })).toEqual(["changed"]);
  });

  it("goes by the server's confirmation while the session is older", () => {
    const confirmed = { ...change, isConfirmed: true };
    const earlier = { ...change, salt: "earlier" };
    expect(told([earlier, confirmed])).toEqual(["changed"]);
    expect(told([earlier, confirmed], { serverSalt: "new" })).toEqual([
      "changed",
    ]);
    // Changed again since, on another device.
    expect(told([confirmed], { serverSalt: "other" })).toEqual([]);
    const running = { userId: "user", salt: "new", step: "confirmed" as const };
    expect(told([earlier, confirmed], { running })).toEqual(["changed"]);
    expect(told([{ ...confirmed, dismissed: "changed" as const }])).toEqual([]);
  });

  it("tells nobody of someone else's change, though the salt fits", () => {
    expect(told([change, refused], { userId: "another" })).toEqual([]);
  });

  it("leaves a change that is running to the settings page, until its reply is late", () => {
    const running = { userId: "user", salt: "new" };
    const earlier = { ...change, salt: "earlier" };
    const sending = { running: { ...running, step: "sending" as const } };
    expect(told([change, refused], sending)).toEqual([]);
    expect(told([change, earlier], sending)).toEqual(["unknown"]);
    // The server has said that it's done, which a lost connection can't change.
    const confirmed = {
      changes: [],
      running: { ...running, step: "confirmed" as const },
    };
    expect(reducer(confirmed, noteLostConnection()).running!.step).toBe(
      "confirmed"
    );
    const unanswered = { running: { ...running, step: "unanswered" as const } };
    expect(told([change], unanswered)).toEqual(["unknown"]);
  });
});
