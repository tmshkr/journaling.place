import { useSyncExternalStore } from "react";
import { createAuthClient } from "better-auth/react";
import { magicLinkClient } from "better-auth/client/plugins";
import { hasUnsavedOf, onUnsavedChange } from "src/services/unsaved";
import { SessionUser } from "src/types";

export const authClient = createAuthClient({ plugins: [magicLinkClient()] });

const sessionStore = authClient.$store.atoms.session;

/**
 * `expired` means that the user was signed in on this page, and hasn't logged
 * out. The entries stay open, and the app asks them to sign in again.
 *
 * `replaced` means that another account has signed in, and that this tab still
 * has typed text of its own one that isn't stored. It stays that one's until
 * the text is stored or given up, and doesn't use the other's session.
 */
export type SessionStatus =
  "loading" | "authenticated" | "expired" | "replaced" | "unauthenticated";

/** The user who was signed in last. A logout reloads the page. */
let accountUser: SessionUser | null = null;

export function useSession() {
  const { data, isPending } = authClient.useSession();
  const user = (data?.user ?? null) as SessionUser | null;
  // The tab changes over as soon as the text is stored.
  const isReplaced = useSyncExternalStore(
    onUnsavedChange,
    () => isOtherUser(user),
    () => false
  );
  if (isReplaced) return { user: accountUser, status: "replaced" as const };
  if (user) accountUser = user;

  let status: SessionStatus = "unauthenticated";
  if (user) status = "authenticated";
  else if (accountUser) status = "expired";
  else if (isPending) status = "loading";

  return { user: accountUser, status };
}

/**
 * The user whose entries are open, for code outside of React components. Unlike
 * getSessionUser(), it returns them too when their session has expired.
 */
export function getAccountUser(): SessionUser | null {
  return getSessionUser() ?? accountUser;
}

/** Whoever the session is of. */
const signedInUser = (): SessionUser | null =>
  sessionStore.get().data?.user ?? null;

/** Whether this tab stays its last user's though this one is signed in. */
const isOtherUser = (user: SessionUser | null) =>
  !!user &&
  !!accountUser &&
  user.id !== accountUser.id &&
  hasUnsavedOf(accountUser.id);

/**
 * The signed-in user, for code outside of React components. It's null while the
 * session is one that this tab mustn't use (`replaced`).
 */
export function getSessionUser(): SessionUser | null {
  const user = signedInUser();
  return isOtherUser(user) ? null : user;
}

/**
 * The user who is signed in while this tab is still another one's (`replaced`),
 * or null.
 */
export function getOtherUser(): SessionUser | null {
  const user = signedInUser();
  return isOtherUser(user) ? user : null;
}

/** The id of the session, or null if nobody is signed in. */
export function getSessionId(): string | null {
  return sessionStore.get().data?.session.id ?? null;
}

/**
 * Asks the server for the session that this browser has now, or null if nobody
 * is signed in. Another tab may have signed in since this one loaded its
 * session, which stays as it is, perhaps with another account.
 *
 * @throws If the server doesn't answer within the timeout, in milliseconds.
 */
export async function askForSession({ timeout }: { timeout: number }) {
  const { data, error } = await authClient.getSession({
    fetchOptions: { timeout },
  });
  if (error) throw new Error("Unable to load the session");
  return data && { id: data.session.id, userId: data.user.id };
}

interface RefreshOptions {
  /** How many milliseconds to wait for the server. For ever by default. */
  timeout?: number;
}

/**
 * Reloads the session. It doesn't throw if that fails, or takes too long.
 *
 * @returns True once getSessionUser() returns the user as it is in the
 *   database. False if the session couldn't be reloaded, and getSessionUser()
 *   returns the user from before, or null if the server refused the session.
 */
export async function refreshSession({ timeout }: RefreshOptions = {}) {
  if (!timeout) return reloadSession();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isTooLate = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeout);
  });
  return Promise.race([reloadSession(), isTooLate]).finally(() =>
    clearTimeout(timer)
  );
}

async function reloadSession() {
  await sessionStore.get().refetch();

  // Another refetch, such as the one when the window gets focus, cancels this
  // one, which then resolves early. Wait for whichever is still running.
  if (sessionStore.get().isRefetching) {
    await new Promise<void>((resolve) => {
      const unsubscribe = sessionStore.listen(({ isRefetching }) => {
        if (isRefetching) return;
        unsubscribe();
        resolve();
      });
    });
  }
  // A failed reload keeps the old user and only sets the error.
  return !sessionStore.get().error;
}
