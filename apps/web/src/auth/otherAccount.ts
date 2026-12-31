// Keeps a browser to one account at a time: while someone is signed in, a
// sign-in link for another account is refused, and still works afterwards.
import { createHash } from "node:crypto";
import type { AuthContext, GenericEndpointContext } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";

/** How the magic-link plugin stores a link's token, which findLinkEmail() follows. */
export const magicLinkStorage = { storeToken: "hashed" } as const;

/** Tells the user why the link was refused (pages/signin/other-account.tsx). */
export const OTHER_ACCOUNT_PAGE = "/signin/other-account";

type InternalAdapter = Pick<
  AuthContext["internalAdapter"],
  "findVerificationValue"
>;

/**
 * Finds the address that a sign-in link was sent to, without using the link up.
 * Only someone who has the link knows its token.
 *
 * @returns Null if the link is invalid, has expired or was used.
 * @throws If that can't be told, such as because the database can't be reached.
 */
export async function findLinkEmail({
  token,
  internalAdapter,
}: {
  token: string;
  internalAdapter: InternalAdapter;
}): Promise<string | null> {
  // The plugin doesn't export its own function for this.
  const hash = createHash("sha256").update(token).digest("base64url");
  const link = await internalAdapter.findVerificationValue(
    `magic-link:${hash}`
  );
  if (!link || new Date(link.expiresAt) <= new Date()) return null;
  return JSON.parse(link.value).email;
}

/** The id of the user who is signed in in the browser, or null. */
async function findSignedInUserId({
  getSignedCookie,
  context,
}: GenericEndpointContext) {
  // Not getSessionFromCtx(), which also returns null if the database fails.
  const { name } = context.authCookies.sessionToken;
  const sessionToken = await getSignedCookie(name, context.secret);
  if (!sessionToken) return null;
  const found = await context.internalAdapter.findSession(sessionToken);
  if (!found || new Date(found.session.expiresAt) <= new Date()) return null;
  return found.user.id;
}

/**
 * A Better Auth hook that sends the user to OTHER_ACCOUNT_PAGE instead of
 * accepting a link for another account than the one that is signed in. Any error
 * here keeps the link from being accepted.
 */
export const refuseOtherAccount = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/magic-link/verify") return;
  const token = ctx.query?.token;
  // The plugin says what is wrong with it.
  if (typeof token !== "string") return;

  const signedInUserId = await findSignedInUserId(ctx);
  if (!signedInUserId) return;
  const { internalAdapter, baseURL } = ctx.context;
  const email = await findLinkEmail({ token, internalAdapter });
  if (!email) return;
  // As the plugin looks the user up. There is none yet for a new address.
  const linked = await internalAdapter.findUserByEmail(email);
  if (linked?.user.id === signedInUserId) return;

  const page = new URL(OTHER_ACCOUNT_PAGE, baseURL);
  page.searchParams.set("token", token);
  throw ctx.redirect(page.toString());
});
