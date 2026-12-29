import { Fragment, useEffect, useRef } from "react";
import { clsx } from "clsx";
import { Dialog, Transition } from "@headlessui/react";

import { useAppDispatch, useAppSelector } from "src/store";
import { closeLogoutWarning } from "src/store/logout";
import { selectModal, setModal } from "src/store/modal";
import { CreateNewEntryModal } from "./CreateNewEntryModal";
import { DecryptionError } from "./DecryptionError";
import { DeleteEntryModal } from "./DeleteEntryModal";
import { LogoutWarning } from "./LogoutWarning";
import { PasswordInput } from "./PasswordInput";
import { PreviousPassword } from "./PreviousPassword";
import { ReviewVersions } from "./ReviewVersions";
import { UndecryptableJournals } from "./UndecryptableJournals";

const modals = {
  CreateNewEntryModal,
  DecryptionError,
  DeleteEntryModal,
  LogoutWarning,
  PasswordInput,
  PreviousPassword,
  ReviewVersions,
  UndecryptableJournals,
};

interface ModalProps {
  /** Leaves out the dialogs that ask for a password and can't be closed. */
  arePasswordsHidden?: boolean;
}

export function Modal({ arePasswordsHidden = false }: ModalProps) {
  const dispatch = useAppDispatch();
  const selected = useAppSelector(selectModal);
  const isHidden = arePasswordsHidden && selected.keepOpen;
  const modal = isHidden ? { ...selected, isVisible: false } : selected;
  // A dialog stays the same while it fades out.
  const shownName = useRef(modal.name);
  if (modal.isVisible) shownName.current = modal.name;
  const name = shownName.current;

  // Each time that one opens, it gets a new Transition. If one opened while
  // Headless UI was still removing the last, it could stay empty, with the page
  // behind it blocked, or never show.
  const wasVisible = useRef(false);
  const openings = useRef(0);
  if (modal.isVisible && !wasVisible.current) openings.current++;
  wasVisible.current = modal.isVisible;

  // Headless UI only does this when a dialog opens, and not when another one
  // takes its place.
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!panel.current || panel.current.contains(document.activeElement)) return;
    panel.current
      .querySelector<HTMLElement>("input, button:not(:disabled)")
      ?.focus();
  }, [name]);

  if (!name) return null;
  // Render the modal as its own component. Passing the function itself as
  // Dialog.Panel's child makes Headless UI call it as a render prop, so its
  // hooks run in the panel's render and switching modals crashes React
  // ("Rendered fewer hooks than expected").
  const ModalContent = modals[name];
  // On phones it slides up from the bottom, within reach of the thumb.
  const isSheet = name === "CreateNewEntryModal";

  return (
    <Transition.Root
      key={openings.current}
      appear
      show={modal.isVisible}
      as={Fragment}
    >
      <Dialog
        as="div"
        className="relative z-50"
        onClose={() => {
          if (modal.keepOpen) return;
          if (name === "LogoutWarning") dispatch(closeLogoutWarning());
          else dispatch(setModal({ isVisible: false }));
        }}
      >
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-300"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-200"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-scrim transition-opacity" />
        </Transition.Child>

        <div className="fixed inset-0 z-10 overflow-y-auto">
          <div
            className={clsx(
              "flex min-h-full justify-center sm:items-center sm:p-4",
              isSheet ? "items-end pr-1.5 pt-4" : "items-center p-4",
            )}
          >
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-300"
              enterFrom="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
              enterTo="opacity-100 translate-y-0 sm:scale-100"
              leave="ease-in duration-200"
              leaveFrom="opacity-100 translate-y-0 sm:scale-100"
              leaveTo="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
            >
              <Dialog.Panel
                ref={panel}
                className={clsx(
                  "sheet relative w-full overflow-hidden transition-all",
                  // Two texts beside each other.
                  name === "ReviewVersions" ? "max-w-[860px]" : "max-w-[480px]",
                  isSheet
                    ? "pb-[26px] max-sm:!rounded-[0_18px_0_0] sm:pb-3"
                    : "px-6 py-7",
                  // Its texts need the height of a small phone.
                  name === "ReviewVersions" && "short:py-4",
                )}
              >
                <ModalContent />
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition.Root>
  );
}
