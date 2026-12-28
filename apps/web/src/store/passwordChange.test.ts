import { describe, expect, it } from "vitest";
import { passwordNotices } from "./passwordChange";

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

  it("tells nobody of someone else's change, though the salt fits", () => {
    expect(told([change, refused], { userId: "another" })).toEqual([]);
  });

  it("leaves a change that is running to the settings page, until its reply is late", () => {
    const running = { userId: "user", salt: "new" };
    const earlier = { ...change, salt: "earlier" };
    const sending = { running: { ...running, step: "sending" as const } };
    expect(told([change, refused], sending)).toEqual([]);
    expect(told([change, earlier], sending)).toEqual(["unknown"]);
    const unanswered = { running: { ...running, step: "unanswered" as const } };
    expect(told([change], unanswered)).toEqual(["unknown"]);
  });
});
