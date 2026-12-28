import { createAuthClient } from "better-auth/react";
import { magicLinkClient } from "better-auth/client/plugins";
import { SessionUser } from "src/types";

export const authClient = createAuthClient({ plugins: [magicLinkClient()] });

const sessionStore = authClient.$store.atoms.session;

export type SessionStatus = "loading" | "authenticated" | "unauthenticated";

export function useSession() {
  const { data, isPending } = authClient.useSession();
  const user = (data?.user ?? null) as SessionUser | null;

  let status: SessionStatus = "unauthenticated";
  if (user) status = "authenticated";
  else if (isPending) status = "loading";

  return { user, status };
}

/** The signed-in user, for code outside of React components. */
export function getSessionUser(): SessionUser | null {
  return sessionStore.get().data?.user ?? null;
}

/**
 * Reloads the session. It doesn't throw if that fails.
 *
 * @returns True once getSessionUser() returns the user as it is in the
 *   database. False if the session couldn't be reloaded, and getSessionUser()
 *   returns the user from before, or null if the server refused the session.
 */
export async function refreshSession() {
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
