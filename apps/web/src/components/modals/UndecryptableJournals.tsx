import { Dialog } from "@headlessui/react";
import { useAppDispatch } from "src/store";
import { setModal } from "src/store/modal";
import { getUndecryptableJournals } from "src/services/journal";

// Shown when some, but not all, journals fail to decrypt. The password is
// right, so the user can keep using the app; the failed entries are
// marked in the list and opened read-only.
export function UndecryptableJournals() {
  const dispatch = useAppDispatch();
  const count = getUndecryptableJournals().length;
  const entries = count === 1 ? "1 entry" : `${count} entries`;

  return (
    <div data-test="UndecryptableJournals">
      <Dialog.Title as="h3" className="font-print text-[28px] leading-[30px]">
        Some entries couldn&apos;t be decrypted
      </Dialog.Title>
      <div className="my-5 space-y-3 text-[15px] leading-6">
        <p>
          {entries} couldn&apos;t be decrypted with your current password. They
          may have been encrypted with an earlier password.
        </p>
        <p>
          They&apos;re marked in your journal list and can&apos;t be edited.
          Your other entries are unaffected.
        </p>
      </div>
      <button
        type="button"
        onClick={() => dispatch(setModal({ isVisible: false }))}
        className="btn-primary"
      >
        OK
      </button>
    </div>
  );
}
