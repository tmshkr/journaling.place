# What is only kept for old clients

A tab that was opened before the web app kept entries on the device goes on working until it's reloaded. It calls the `journal` and `user` procedures, over `/trpc` or, if it's from after the move to oRPC, over `/orpc`. This lists what is only there for such tabs, and for a rollback to that code, and the order to remove it in.

**Start once no such tab is left and no rollback to before `keyCheck` is planned.** The server logs one line for each connection of such a tab, without saying whose it is: `Old client: /trpc`, or `Old client: ` and the procedure that it called over `/orpc`. Count them in the log of the app's pods:

```sh
kubectl logs --namespace <namespace> --selector app.kubernetes.io/instance=jp-<stack> --tail=-1 | grep -c "Old client:"
```

⚠️ **Finding none doesn't prove that none is left.** This log starts again with each pod and each restart of a container, and `kubectl logs` only shows its newest file (10 MiB by default). So count several times over some weeks, and check how far back the log goes. A tab that is open but does nothing over `/orpc` isn't counted either.

The number can also be too high. A tab that reconnects is counted again, and anything that opens `/trpc` counts, such as a bot, or a tab whose session has expired.

A tab that is refused shows an error until it's reloaded, and what is typed in it isn't saved, so rather wait too long.

**A tab from before local-first sync can't change the password any more.** `user.updatePassword` refuses it and changes nothing, because such a change could write an older text over a newer one, and another old tab could go on saving with the old key. The tab says "Password could not be updated. Please try again.", which doesn't help: the server's own message, to reload the page, is only in the browser's console. The old password stays valid. Until it's reloaded, the tab also shows the entries it opens as "couldn't be decrypted", and read-only, because it has already encrypted its copies with the new password. Nothing is wrong with them on the server. Setting the first password of a new account still works.

## The order

The move to Postgres is planned to do steps 1 to 3 in one go: it stops all writes, numbers every entry and copies them, and the new server starts without this code. The steps below are for doing it without that move.

⚠️ Steps 1 to 3 are separate deployments. An entry without a number is never pulled, so if the numbering goes too early, entries written by old clients disappear from the app.

### 1. Refuse old clients

- `/trpc`: `apps/trpc-server/src/legacyTrpc.ts` and its use in `createServer.ts`, with the tests, the path in `caddy/Caddyfile`, and the packages `@trpc/server` and `@trpc/client`
- `journal.createJournal`, `updateJournal`, `updateJournalStatus` and `getJournals`, with their tests
- `user.updatePassword`, which already refuses every call, with its tests
- In `sync/userWrite.ts`, the `legacySalt` kind of `WriterKey`, and the check of `User.legacyWritesBlocked`
- `oldClients.ts` and its two uses in `createServer.ts`, with their tests
- In `user.setSalt`, make `keyCheck` required, and drop the `$unset`

### 2. Number every entry of every user

Once no pod runs the code from before step 1, call `stampJournals` for each user, those included who never came back. Then check that this finds nothing:

```js
db.Journal.countDocuments({
  $or: [
    { syncSeq: { $exists: false } },
    { $expr: { $ne: [{ $ifNull: ["$iv", null] }, { $ifNull: ["$stampedIv", null] }] } },
    { $expr: { $ne: ["$status", "$stampedStatus"] } },
  ],
})
```

⚠️ **After any rollback to before step 1, do step 2 again before you deploy step 3 again.** The older code has written entries since that have no number, or an outdated one.

### 3. Stop looking for old code's changes

It reads the user's entries on every write and pull.

- `sync/stamp.ts`, its call in `pull`, and `numberEntries` and `unnumbered` in `sync/numbering.ts`
- `inUserSequence`, which becomes part of `userWrite`
- `stamped`, and the fields `stampedIv`, `stampedStatus` and `writtenAt` of `Journal`. `withBytesJson` leaves them out of what is sent
- `User.legacyWritesBlocked`, also in `sync.changePassword`

### 4. Whenever it suits

- **In the web app:** `journalStore`. In `cryptoStore`, `key` and `salt` say which key is current, so that needs another item first. A device that hasn't opened the app since has only those two, and is asked for the password once `keepStoredKey` is gone. So are keys without an `owner` (`findOthersKeys`), and the last branch of `checkForLogout` is for tabs that only remove the keys.
- **The name** `trpc-server`, in the workspace, `packages/env`, `pm2/`, the Dockerfiles and the scripts.

## What stays

- **`journal.getTestJournals`, and the check of a password by entries** (`tryEntries`). An account only gets a key check from a device that can read every entry, so some never will. Without this, their password couldn't be checked, and an entry written with a mistyped password couldn't be opened on a new device.
- `sync.addKeyCheck` and `missingKeyCheck.ts`, for accounts that haven't been opened since.
- `authorizedProcedure`, which `getTestJournals`, `setSalt` and `updateNotifications` use.
- The checks in `toSyncEntries` for text or a prompt on a deleted entry, which older code left in the database.
