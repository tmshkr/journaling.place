// Notes a logout on this device where every tab can read it at once, also one
// that was frozen, or in the back/forward cache, when the user logged out.
const LAST_LOGOUT = "last-logout";
const NEEDS_CLEANUP = "logout-needs-cleanup";
const PENDING_SIGN_OUT = "pending-sign-out";
/** In place of the user's id, if the logout didn't note who it was. */
const UNKNOWN_USER = "true";

function getItem(name: string) {
  try {
    return localStorage.getItem(name);
  } catch {
    // Blocked, or this runs on the server.
    return null;
  }
}

function setItem(name: string, value: string) {
  try {
    localStorage.setItem(name, value);
  } catch (error) {
    console.error("Unable to note the logout", (error as Error)?.name);
  }
}

function removeItem(name: string) {
  try {
    localStorage.removeItem(name);
  } catch (error) {
    console.error("Unable to remove a note", (error as Error)?.name);
  }
}

/** The last logout that this page knew of when it was loaded. */
let logoutBefore = getItem(LAST_LOGOUT);

/** A sign-out that the server was asked for, and may have carried out. */
export interface PendingSignOut {
  /** The session that ends with it. It can't be used to sign in. */
  sessionId: string | null;
  /** Who logs out. The keys on this device can still be another account's. */
  userId: string | null;
  /** When it was asked for, in milliseconds. */
  at: number;
}

/**
 * Notes that the server is about to be asked to end the session. If this tab is
 * closed before the answer, another one or the next page finds out what
 * happened.
 */
export function noteSignOut({ sessionId, userId }: Omit<PendingSignOut, "at">) {
  const signOut: PendingSignOut = { sessionId, userId, at: Date.now() };
  setItem(PENDING_SIGN_OUT, JSON.stringify(signOut));
}

/** The sign-out whose end isn't known, or null if there is none. */
export function pendingSignOut(): PendingSignOut | null {
  const text = getItem(PENDING_SIGN_OUT);
  return text && JSON.parse(text);
}

/** Notes that the server hasn't carried it out, and won't any more. */
export function forgetSignOut() {
  removeItem(PENDING_SIGN_OUT);
}

interface LogoutOptions {
  /** This page has no entries open, and removes the keys itself. */
  isPageUnaffected?: boolean;
}

/** Notes that the user has logged out, and that the keys have to be removed. */
export function noteLogout({ isPageUnaffected = false }: LogoutOptions = {}) {
  setItem(NEEDS_CLEANUP, pendingSignOut()?.userId ?? UNKNOWN_USER);
  setItem(LAST_LOGOUT, String(Date.now()));
  if (getItem(PENDING_SIGN_OUT)) forgetSignOut();
  if (isPageUnaffected) logoutBefore = getItem(LAST_LOGOUT);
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

/** Who has logged out, if that is known and the keys aren't removed yet. */
export function loggedOutUserId() {
  const userId = getItem(NEEDS_CLEANUP);
  return userId === UNKNOWN_USER ? null : userId;
}

/** Notes that the keys are removed. */
export function noteCleanedUp() {
  removeItem(NEEDS_CLEANUP);
}
