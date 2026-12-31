---
paths:
  - "apps/web/src/services/sync/{review,setAside,conflicts,refusals,database}*.ts"
  - "apps/web/src/services/readOnlyContents*.ts"
  - "apps/web/src/store/setAside.ts"
  - "apps/web/src/components/{SetAsideNotice,ReadOnlyEntry}.tsx"
  - "apps/web/src/components/setAsideText*.ts"
  - "apps/web/src/components/modals/{Review,review,EarlierPassword,skippingText}*"
  - "apps/web/src/lib/quill.ts"
  - "packages/e2e/tests/conflicts.spec.ts"
---

# Versions that were set aside

The user decides about them (`sync/review.ts`). A line on every page (`SetAsideNotice`) counts the entries that have other versions, and "Review" opens `ReviewVersions`, which never opens by itself. It decrypts one version at a time, beside the entry's own text, and keeps both only in the component.

- **A version is removed only once its text is stored in an entry, or the user has discarded it.** Never because the entry has the same `contentId`: its text may not have reached the server.
- **Each choice does nothing if the entry isn't the one that was on screen** (`contentId` and status, `ChangedMeanwhileError`). What was typed in this tab is stored before that. Both choices that lose a text ask once more.
- **A discarded version whose entry still has its text unsynced** (`isPending`) stays as a row with the reason `discarded` and no text, which isn't shown or counted. `isGivenUp` goes by it, so that the edit is never sent. Remove such rows only with `forgetDiscarded`, once the entry has another text.
- Using a version leaves an entry in the Trash there. A new entry's id is derived from the version, so that two tabs don't make two.
- One entry can have several versions. A new reason for setting one aside (`SetAsideReason`) needs a sentence in `reviewText.ts`.
- The store has only ids, reasons and dates (`store/setAside.ts`), which keeps RxDB out of the main bundle.
- Texts that are only to be read go through `readOnlyContents`, which leaves out everything embedded except pictures. Import Quill from `src/lib/quill.ts`, which registers the app's formats.
- On a phone, some of both texts and the hint to scroll have to be in view before anything can be chosen, also sideways and below a message (`conflicts.spec.ts`).
