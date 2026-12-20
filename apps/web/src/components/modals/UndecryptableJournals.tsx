import { Dialog } from "@headlessui/react";
import { useAppDispatch } from "src/store";
import { setModal } from "src/store/modal";
import { getUndecryptableJournals } from "src/services/journal";

const buttonClasses =
  "block m-auto items-center gap-x-2 rounded-md bg-indigo-600 py-2.5 px-3.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";

// Shown when some, but not all, journals fail to decrypt. The password is
// right, so the user can keep using the app; the failed entries are
// marked in the list and opened read-only.
export function UndecryptableJournals() {
  const dispatch = useAppDispatch();
  const count = getUndecryptableJournals().length;
  const entries = count === 1 ? "1 entry" : `${count} entries`;

  return (
    <div data-test="UndecryptableJournals">
      <div className="text-center">
        <Dialog.Title as="h3" className="text-base font-semibold text-gray-900">
          Some entries couldn&apos;t be decrypted
        </Dialog.Title>
      </div>
      <div className="my-5 text-center text-sm text-gray-500">
        <p className="my-2">
          {entries} couldn&apos;t be decrypted with your current password. They
          may have been encrypted with an earlier password.
        </p>
        <p className="my-2">
          They&apos;re marked in your journal list and can&apos;t be edited.
          Your other entries are unaffected.
        </p>
      </div>
      <button
        type="button"
        onClick={() => dispatch(setModal({ isVisible: false }))}
        className={buttonClasses}
      >
        OK
      </button>
    </div>
  );
}
