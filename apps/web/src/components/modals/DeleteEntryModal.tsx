import { useState } from "react";
import { Dialog } from "@headlessui/react";
import { useQueryClient } from "react-query";
import { JournalStatus } from "@prisma/client";

import { useAppDispatch, useAppSelector } from "src/store";
import { selectModal, setModal } from "src/store/modal";
import { setNetworkStatus, NetworkStatus } from "src/store/network";
import type { JournalCache } from "src/services/journal";
import { trpc } from "src/services/trpc";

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
    dispatch(setNetworkStatus(NetworkStatus.pending));
    try {
      await trpc.journal.updateJournalStatus.mutate({
        id: journalId,
        status: JournalStatus.DELETED,
      });
    } catch (err) {
      console.error(err);
      dispatch(setNetworkStatus(NetworkStatus.failed));
      setHasFailed(true);
      setIsDeleting(false);
      return;
    }
    dispatch(setNetworkStatus(NetworkStatus.succeeded));
    close();
    // A sync that is already running may have missed the deletion.
    queryClient.invalidateQueries("journal", undefined, {
      cancelRefetch: true,
    });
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
