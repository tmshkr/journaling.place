import type { BetterAuthOptions } from "better-auth";

/**
 * Better Auth allows 100 requests per 10 seconds from an address to a path, but
 * its count only starts over after 10 seconds without a request. Pages read the
 * session each time they load, so people sharing an address could use it up
 * without ever being fast, and a refused read looks like being signed out. With
 * a window of a second, a short pause is enough to start over, and only a flood
 * is refused.
 */
export const rateLimit = {
  customRules: { "/get-session": { window: 1, max: 100 } },
} satisfies BetterAuthOptions["rateLimit"];
