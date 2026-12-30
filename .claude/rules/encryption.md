---
paths:
  - "apps/web/src/services/{crypto,cipher,keyring,keyCheck,keysOwner,serverSalt,localForage}*.ts"
  - "apps/web/src/services/passwordChange*.ts"
  - "apps/web/src/store/passwordChange*.ts"
  - "apps/web/src/services/sync/{account,entries,setAside,replication,tidyKeys,missingKeyCheck}*.ts"
  - "apps/web/src/components/PasswordChangeNotice.tsx"
  - "apps/web/src/components/modals/{PasswordInput,PreviousPassword,EarlierPassword,DecryptionError}.tsx"
  - "apps/web/src/pages/{settings,_app}.tsx"
  - "apps/trpc-server/src/sync/{keyCheck,changePassword}*.ts"
  - "apps/trpc-server/src/user/**"
  - "apps/trpc-server/src/journal/getTestJournals*.ts"
---

# Keys and passwords

Key = PBKDF2(SHA-256, 100k iterations, the user's 16-byte `User.salt`) → AES-GCM 256, non-extractable. The text is a Quill Delta as JSON. `services/cipher.ts` has the derivation and encryption, `keyring.ts` the keys, and `crypto.ts` decides which one is current.

## Keys on the device (`keyring.ts`)

- **Each key is a `cryptoStore` item of its own**, named by its salt (`keyring:<salt>`), so that two tabs can add keys without overwriting each other's. `key` and `salt` are the current key again, for older versions of the app. `owner` is the user that all of them belong to (`accounts.md`).
- **Whatever stores something encrypted outside `saveEntry` calls `keepKeyStored` afterwards**, as `saveEntry` does. Another tab can drop a key that this one still encrypts with.
- An earlier key stays until nothing on this device is encrypted with it, in any account's database (`sync/tidyKeys.ts`, in the tab that syncs, after the first pull and whenever everything is synced). Logging out and "Clear Local Data" remove them all. While something isn't synced or was set aside, or that can't be told, "Clear Local Data" keeps the entries, and says so.
- `keyring.ts` imports nothing from the store, the API or `_app`, so that sync code and tests can use it alone.

## Which key is current (`setKey`)

- It makes no key current until it has decided. If the server's salt isn't the stored one, or the key turned out to be stale (`unlockAgain`), it refreshes the session first. While that fails, the app says that it's waiting, and it tries again after 1 up to 30 seconds, or once the browser is online.
- With a key for the server's salt, it opens the entries (`startAccount`), and tries that again in the same way if the browser can't open the database. Without one, the password was changed elsewhere: the app asks for it, and looks for the key again when the user comes back to the tab. If the server has no salt, the account is new, and the app asks for a new password.
- Only the tab that syncs hears from the server that its key is stale. `tellOtherTabs` (`passwordChangeRecords.ts`) has the others check theirs.

## Checking a password (`checkKey`)

The key check is a fixed text (`KEY_CHECK_TEXT`), encrypted with the user's key (`User.keyCheckCiphertext` and `keyCheckIv`). A password whose key decrypts it is right.

- **The check belongs to `User.salt`, and doesn't say so itself. Whatever writes the salt also writes the check, or unsets it, in the same update**: `user.setSalt` and `sync.changePassword`. `sync.addKeyCheck` adds one only where there is none, and only if the client's salt is the user's. A trigger in the database (`User_salt_with_keyCheck`) refuses an update that changes the salt and leaves the check.
- **A key that fails the check is still accepted if it decrypts an entry** (`tryEntries`): one of the 5 most recently updated on the server (`journal.getTestJournals`), or one on this device with the current salt (`findSamples`). An account without entries used to accept any password, so a device can have a mistyped one, and only that reads what it wrote. One entry is enough, because another can be damaged or have another key. **"There are no entries" means that nothing can tell** (`unknown`) if the account has no check, but that the password is wrong after a check that failed.
- `sync.getKeyCheck` reads the check with the salt, in one query. It's never in the session, which can be older. If it or the entries can't be read, or the salt isn't the session's, the password "couldn't be checked", which isn't a wrong password.
- **An account from before there were checks gets one from a device that has the key** (`sync/missingKeyCheck.ts`), once that has every entry, all are synced, and its key decrypts all those with the current salt. If one doesn't decrypt, the account may have two passwords, and it isn't known which one the user goes by. So some accounts never get a check, and for those the entries decide. The first check that is stored stays.
- **A password that nothing can check (`unknown`: no check and no entries) has to be entered twice.** Never accept it at once: a typo would get the check, and the real password would then be refused everywhere, without a reset. `createKey` returns the account's salt instead, `PasswordInput` asks again (`ConfirmUnchecked`), and with that salt as `confirmedSalt` it checks once more and stores the key check before the key. If another device's check is there first, that one decides.
- `createKey` saves a new account's salt before it stores the key. If that call fails, it reloads the session: if the account has a salt by now, the password has to be the one for that. The server refuses `getTestJournals` on a connection from before the salt, so the check is then repeated on a new one (`checkKeyOnAnyConnection`).
- **A device goes on using a key that it has, without comparing it with the check.** Never have it ask for the password without first keeping that key: `saveKey` replaces the key for the same salt, and what only the old one decrypts would be lost.

## Changing the password (`passwordChange.ts`)

It waits until everything typed here is synced (except edits that need an earlier password, which keep their key), pulls every entry into memory, encrypts them again, and sends them in one `sync.changePassword` call with the new salt and key check. An edit made here meanwhile stays `dirty`, and is sent with the new key.

- **The server refuses it if an entry with text is missing**, because nothing could decrypt that one again, or if anything was written after the pull (`OUT_OF_DATE`). Then it starts again, up to 3 times.
- The API server closes the connection over 100 MiB (`ws`'s `maxPayload`), so a larger journal is refused first (`passwordChangeSize.ts`).
- **The new key is stored before the call** (`addPendingKey`), with a `change:<salt>` item (`PasswordChange`) so that no tab drops it. If the answer is lost, the server's salt decides, also after a reload or in another tab. The server may still carry out a request that got no answer. That doesn't block another change: whichever comes first makes the server refuse the other as `STALE_KEY`.
- **Only the session says whose salt it is.** Never decide anything about a password change from the salt in a `pull`: after another account has signed in, it can be that one's.
- **The user has to know which password is valid**, or they're locked out on their next device. `PasswordChangeNotice` tells them on every page, in every tab and after a reload, until they dismiss it. `passwordNotices` (`store/passwordChange.ts`) derives what it says from the user's `change:` items and the salt in their session:

  | Salt in the session | It says |
  | --- | --- |
  | The new one, or the item has `isConfirmed` | Changed |
  | The old one, and the item has a `refusal` | Not changed |
  | The old one | The change may still go through, however long ago it was |
  | Another | Nothing: it was changed elsewhere, and `refreshServerSalt` removes the item |

  Tabs tell each other to look again over a `BroadcastChannel` (`passwordChangeRecords.ts`).
