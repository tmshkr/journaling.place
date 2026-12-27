import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createUnsubscribeToken,
  readUnsubscribeToken,
} from "./unsubscribeToken";

// Made by next-auth 4.24.7's `encode`, for reader@example.com. It expires in
// about 100 years.
const NEXTAUTH_TOKEN =
  "eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0..q4xAOxosP_efZgzu.4kicwhVKFIypbMZ2vidFUWoJKg9SXOUWfgRZFkk70ySkgr5wY-TNqnBpLn-ni152l6JTpu12tCRaNyTHwu88sRFpuRSMgeQRh8yMwT9-eo6WiFII5IJyCYYn-uM3Vv14ztmDXF42yLdDfqW7Hw.I1GFm24cSQ3A3G9TKJFIFw";

beforeEach(() => {
  vi.stubEnv("EMAIL_SECRET", "test-email-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("unsubscribe token", () => {
  it("can be read back", async () => {
    const token = await createUnsubscribeToken("reader@example.com");
    await expect(readUnsubscribeToken(token)).resolves.toMatchObject({
      email: "reader@example.com",
    });
  });

  it("can be read from emails sent before NextAuth was replaced", async () => {
    await expect(readUnsubscribeToken(NEXTAUTH_TOKEN)).resolves.toMatchObject({
      email: "reader@example.com",
    });
  });

  it("is rejected when it was made with another secret", async () => {
    vi.stubEnv("EMAIL_SECRET", "another-secret");
    await expect(readUnsubscribeToken(NEXTAUTH_TOKEN)).rejects.toThrow();
  });
});
