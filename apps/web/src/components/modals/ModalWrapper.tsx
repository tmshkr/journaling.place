import { Fragment, useEffect, useState } from "react";
import { Dialog, Transition } from "@headlessui/react";

import { useAppDispatch, useAppSelector } from "src/store";
import { selectModal, setModal } from "src/store/modal";
import { CreateNewEntryModal } from "./CreateNewEntryModal";
import { DecryptionError } from "./DecryptionError";
import { PasswordInput } from "./PasswordInput";
import { UndecryptableJournals } from "./UndecryptableJournals";

const modals = {
  CreateNewEntryModal,
  DecryptionError,
  PasswordInput,
  UndecryptableJournals,
};

export function Modal() {
  const dispatch = useAppDispatch();
  const modal = useAppSelector(selectModal);
  if (!modal.name) return null;
  // Render the modal as its own component. Passing the function itself as
  // Dialog.Panel's child makes Headless UI call it as a render prop, so its
  // hooks run in the panel's render and switching modals crashes React
  // ("Rendered fewer hooks than expected").
  const ModalContent = modals[modal.name];

  return (
    <Transition.Root show={modal.isVisible} as={Fragment}>
      <Dialog
        as="div"
        className="relative z-50"
        onClose={() => {
          if (modal.keepOpen) return;
          dispatch(setModal({ ...modal, isVisible: false }));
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
          <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity" />
        </Transition.Child>

        <div className="fixed inset-0 z-10 overflow-y-auto">
          <div className="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0">
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-300"
              enterFrom="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
              enterTo="opacity-100 translate-y-0 sm:scale-100"
              leave="ease-in duration-200"
              leaveFrom="opacity-100 translate-y-0 sm:scale-100"
              leaveTo="opacity-0 translate-y-4 sm:translate-y-0 sm:scale-95"
            >
              <Dialog.Panel className="relative transform overflow-hidden rounded-lg bg-white px-4 pt-5 pb-4 text-left shadow-xl transition-all sm:my-8 w-full max-w-lg sm:p-6">
                <ModalContent />
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition.Root>
  );
}
