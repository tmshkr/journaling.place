import type { LogoutFailure } from "src/store/logout";

/** What to tell the user when logging out failed. */
export const logoutFailures: Record<LogoutFailure, string> = {
  offline:
    "You couldn't be logged out, because there is no connection. You're still logged in, and nothing was changed. Please try again once you're online.",
  // The server may have done it, and only its answer is missing.
  server:
    "The server didn't confirm that you're logged out, so you may still be logged in. Nothing was removed from this device. Please try again.",
  notAsked:
    "You couldn't be logged out, because the server can't be reached. You're still logged in, and nothing was changed. Please try again.",
  late: "The server hasn't logged you out yet, but it still may. Nothing was removed from this device. Please try again.",
  signedIn:
    "You couldn't be logged out, so you're still logged in. Nothing was removed from this device. Please try again.",
  passwordChange:
    "You weren't logged out, because your password is being changed. Please try again once that's done.",
  busy: "You weren't logged out, because another tab is busy. Nothing was changed. Please try again.",
};
