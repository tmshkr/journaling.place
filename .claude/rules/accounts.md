---
paths:
  - "apps/web/src/auth/**"
  - "apps/web/src/pages/api/auth/**"
  - "apps/web/src/pages/{_app,settings}.tsx"
  - "apps/web/src/pages/signin*"
  - "apps/web/src/pages/signin/**"
  - "apps/web/src/services/{authClient,crypto,keysOwner,locks,logoutTabs,rpcConnection}*.ts"
  - "apps/web/src/services/sync/{account,ready}*.ts"
  - "apps/web/src/components/{SessionNotices,UnsavedTextNotice}.tsx"
  - "apps/trpc-server/src/{index,session,createServer}.ts"
  - "packages/common/auth/**"
---

# Accounts and sessions

All tabs of a browser profile share one session. Use `getAccountUser` for whose entries are open, and `getSessionUser` for who is signed in on the server (`services/authClient.ts`). Never read the user from Better Auth's store elsewhere.

## Sessions

- **The web app signs users in; the API server only reads their sessions** (`apps/trpc-server/src/session.ts`), once per connection. `packages/common/auth/options.ts` holds the settings that their two Better Auth instances must share. Keep anything that sends email in the web app's `auth.ts`, so that the API server doesn't bundle the mailer.
- The session has only the fields in `SessionUser` (`src/types.ts`), which `toSessionUser` lists, so a new field of `User` isn't sent to the browser by itself.
- **Session reads have their own rate limit** (`auth/rateLimit.ts`). Better Auth's count only starts over after a whole window without a request, so with its default, steady page loads from one address end in 429s, which look like being signed out. Rate limits are off in development.
- **`User.isEmailVerified` is Better Auth's `emailVerified`.** The `emailVerified` field and the `VerificationToken` model are NextAuth's, kept so that a rollback works.
- **`Verification` ids are plain strings**, not ObjectIds. The first sign-in of a user from before Better Auth writes one with an id of its own, which fails on an ObjectId column.

## A password change shuts out clients with the old key

Don't replace this with revoking sessions: tabs share one, and a second tab would go on saving entries with the old key.

| Procedure | Whose salt is checked |
| --- | --- |
| `sync.push`, `sync.changePassword`, `sync.addKeyCheck` | The one that the client sends, in the same transaction or operation as the write |
| The other `sync` ones | None: they check only the session (`sessionProcedure`) and send only the user's own ciphertext |
| `journal` and `user` | The one from when the client connected (`authorizedProcedure`: "Bad salt"), and again in the transaction of a write (`userWrite`) |

- A client that reconnects gets the new salt, so the last check misses one that still has the old key. After `sync.changePassword`, the `journal` writers and `user.updatePassword` are therefore refused for that user for good (`legacyWritesBlocked`). `user.updatePassword`, which only older tabs call, doesn't set that, so after it an older tab that has reconnected with the old key passes both checks.
- `sync` answers a device with an old key in a way that it can learn from: `push` and `addKeyCheck` with `STALE_KEY`, `pull` and `getKeyCheck` with the new salt. From `sync`, UNAUTHORIZED only means that there's no valid session.
- After changing the salt, the client calls `refreshSession()` and reconnects (`resetRpc`).

## An expired session isn't a logout

- `useSession` goes on returning the last user, with the status `expired`: the entries stay open, writing goes on, and `SessionNotices` asks to sign in again. If it expired before they were opened, nothing can be stored (`canStore` in `sync/ready.ts`), so the notice says that and the editor is read-only.
- A sync call refused as UNAUTHORIZED reloads the session, and reconnects if the same user has signed in again (`renewSession` in `sync/account.ts`).
- A tab without a session can still be the one that syncs, as only closing the database gives that up. So it looks for one whenever another tab is opened (`lookForSession` in `logoutTabs.ts`), and `setKey` then connects and syncs again.

## One account at a time

- While someone is signed in, a sign-in link for another account is refused before it's used (`refuseOtherAccount` in `auth/otherAccount.ts`). `/signin/other-account` offers to log out, and the link still works after that. If the session or the link can't be looked up, the link isn't accepted. The hook hashes the link's token as the magic-link plugin does, which `otherAccount.test.ts` checks against the plugin. An expired session refuses nothing.
- **Only one account has keys on a device** (`services/keysOwner.ts`). When another one is signed in, `takeOverKeys` removes the last one's keys before the new ones are read or stored. The last one's tabs first store what is typed in them and close, as in a logout. If one can't, nothing is removed or opened, a notice says so, and the editor is read-only. The entries stay, encrypted, and open again with their password.
  - `setKey` looks at the locks every 2 seconds (`isLastTextLeft`), and only tries again once the text is gone, because each try keeps the other tabs from typing for a moment. A browser without locks has to try each time.
  - Keys without an `owner`, from an older version of the app, are kept if the server's salt, one of the account's entries or one of its password changes needs them.
  - `addKey` refuses to store a key once another account has taken over in another tab.
- When the user's id changes, `_app.tsx` calls `setKey`, which first closes the last account (`closeEntries`): it drops what was decrypted and the keys in memory, and opens a new connection.
- **A tab with typed text that isn't stored stays its account's**, though another one has signed in. `useSession` then returns the last user with the status `replaced`, and `getSessionUser` returns null, so nothing uses the other one's session. `keepForUnsavedText` closes the connection and stops the sync, but keeps the entries open with their key, so that saving can go on. The editor is read-only, as the tab changes over the moment that the text is stored. `UnsavedTextNotice` offers to discard it, and "Log Out" asks that too, because the session that it would end is the other one's.
- Whatever needs the session, such as the settings, says why it can't be used (`expired` and `replaced`).
