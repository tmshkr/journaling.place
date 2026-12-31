import { useState } from "react";
import { Dialog } from "@headlessui/react";
import { useQueryClient } from "react-query";

import { useAppDispatch, useAppSelector } from "src/store";
import { selectModal, setModal } from "src/store/modal";
import type { JournalCache } from "src/services/journal";

// Asks before an entry in the trash is deleted for good.
export function DeleteEntryModal() {
  const dispatch = useAppDispatch();
  const queryClient = useQueryClient();
  const { journalId } = useAppSelector(selectModal);
  // Kept from when the dialog opened, as deleting the entry clears its text.
  const [excerpt] = useState(() => {
    const cache = queryClient.getQueryData<JournalCache>("journal");
    const journal = journalId ? cache?.journalsById[journalId] : undefined;
    return journal?.plaintext?.trim() || journal?.prompt?.text;
  });
  const [isDeleting, setIsDeleting] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);

  const close = () => dispatch(setModal({ isVisible: false }));

  const deleteEntry = async () => {
    if (!journalId) return;
    setIsDeleting(true);
    setHasFailed(false);
    try {
      const { deleteEntryForever } = await import("src/services/sync/entries");
      await deleteEntryForever(journalId);
    } catch (err) {
      console.error(err);
      setHasFailed(true);
      setIsDeleting(false);
      return;
    }
    close();
  };

  return (
    <div data-test="DeleteEntryModal">
      <Dialog.Title as="h3" className="font-print text-[28px] leading-[30px]">
        Permanently delete this entry?
      </Dialog.Title>
      <div className="my-5 space-y-3 text-[15px] leading-6">
        {excerpt && (
          <p className="truncate font-write text-ink-muted">{excerpt}</p>
        )}
        <p>You can&apos;t undo this.</p>
        {hasFailed && (
          <p role="alert" className="text-error">
            The entry couldn&apos;t be deleted. Please try again.
          </p>
        )}
      </div>
      <div className="flex gap-2.5">
        {/* First, so that it has the focus when the dialog opens. */}
        <button type="button" onClick={close} className="btn-secondary">
          Cancel
        </button>
        <button
          type="button"
          onClick={deleteEntry}
          disabled={isDeleting}
          className="btn-primary"
        >
          Delete
        </button>
      </div>
    </div>
  );
}
