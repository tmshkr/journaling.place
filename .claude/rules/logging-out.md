---
paths:
  - "apps/web/src/services/{auth,logoutTabs,logoutMarker,locks,keysOwner}*.ts"
  - "apps/web/src/store/logout*.ts"
  - "apps/web/src/components/{LogoutButton.tsx,logoutFailures.ts,UnsavedTextNotice.tsx}"
  - "apps/web/src/components/modals/{Logout,logout}*"
---

# Logging out

`logout` (`services/auth.ts`) asks every tab to store what is typed, waits a few seconds for the sync, and counts what is only on this device (`countUnsynced`). If there is anything, it only opens `LogoutWarning`, over any other dialog.

- **"Log out anyway" (`force`) keeps the database**, encrypted. What the server accepts syncs when the same account signs in here again.
- Editors are read-only in every tab meanwhile. Logging out is refused while the password is being changed. Only one logout or `takeOverKeys` runs at a time (`runLogout`): a logout waits up to 10 seconds for the other, and then says that it failed.
- The dialogs that ask for a password and can't be closed have a "Log out" button too (`LogoutFromDialog`), and are there again if the user stays. It's no help with a forgotten password, so never suggest that.
- **A tab may not answer**, because it's busy or frozen. Each tab therefore holds a Web Lock (`unsaved-text/<user>/<tab>`) while it has text that isn't stored. If the tab with one is silent, the user is warned and the database stays. In a browser without locks, any silent tab that is known counts. Whether a tab that a phone has suspended keeps its lock hasn't been tested.
- **The server comes first.** The session cookie is HttpOnly, so only the server can end the session. If its answer is missing, the app asks for the session. Nobody signed in means logged out. If anyone is signed in, or the server can't be reached, **nothing is removed**, and the app says what it knows (`LogoutFailure`).
- **The tab can be closed before the answer.** `noteSignOut` therefore stores the session's id, and whose logout it is, before asking.
  - The id comes from the server (`askForSession`), because this tab may know an older session. If it's another account's, it isn't ended: the tab reloads its session, and changes over or becomes `replaced`.
  - While the note is there, another tab or the next page asks the server how it ended (`askAboutSignOut`). If nobody is signed in, it finishes the logout. If the session is still there 30 seconds after the request, the note is dropped. If someone has signed in since, only the page on which they did removes the old keys, before it uses any. While the server can't be reached, the page waits, and doesn't open the entries.
  - A session that is over without a note has expired, which isn't a logout: the keys stay.
- **After the sign-out**, each tab closes the entries and leaves the page (`leavePage`), and every key is removed (`removeAllKeys`). Only `change:` items of other users than `loggedOutUserId` stay, if it isn't known how their password change ended. They have no key in them.
- **The database is removed only if** every tab that was asked has closed it, none has text that isn't stored, and nothing is left unsynced. If that is interrupted, the next page removes the keys (`finishLogout`), but never the database.
- A tab that was frozen or in the back/forward cache compares the time of the last logout in localStorage when it's shown again. If it missed the logout, it closes without writing anything. A page that a logout has closed loads again when Back brings it back.
