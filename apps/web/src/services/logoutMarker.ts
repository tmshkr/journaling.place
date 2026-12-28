// Notes a logout on this device where every tab can read it at once, also one
// that was frozen, or in the back/forward cache, when the user logged out.
const LAST_LOGOUT = "last-logout";
const NEEDS_CLEANUP = "logout-needs-cleanup";

function getItem(name: string) {
  try {
    return localStorage.getItem(name);
  } catch {
    // Blocked, or this runs on the server.
    return null;
  }
}

/** The last logout before this page was loaded. */
const logoutBefore = getItem(LAST_LOGOUT);

/** Notes that the user has logged out, and that the keys have to be removed. */
export function noteLogout() {
  try {
    localStorage.setItem(NEEDS_CLEANUP, "true");
    localStorage.setItem(LAST_LOGOUT, String(Date.now()));
  } catch (error) {
    console.error("Unable to note the logout", (error as Error)?.name);
  }
}

/** Whether the user has logged out, in any tab, since this page was loaded. */
export function isLoggedOut() {
  return getItem(LAST_LOGOUT) !== logoutBefore;
}

/** When the user last logged out, in milliseconds, or 0 if they never did. */
export function lastLogout() {
  return Number(getItem(LAST_LOGOUT));
}

/** Whether a logout hasn't removed the keys, such as because it was closed. */
export function needsCleanup() {
  return getItem(NEEDS_CLEANUP) !== null;
}

/** Notes that the keys are removed. */
export function noteCleanedUp() {
  localStorage.removeItem(NEEDS_CLEANUP);
}
