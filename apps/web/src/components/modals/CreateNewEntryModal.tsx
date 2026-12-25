import { useRouter } from "next/router";
import { Dialog } from "@headlessui/react";
import { useAppDispatch, useAppSelector } from "src/store";
import { setModal, selectModal } from "src/store/modal";
import { currentPrompt } from "src/store/prompt";
import { DocumentTextIcon, DocumentIcon } from "@heroicons/react/24/outline";
import DiceIcon from "@fortawesome/fontawesome-free/svgs/solid/dice.svg";

const rowClasses =
  "flex h-16 w-full items-center gap-3.5 border-t px-[22px] text-left text-[17px] -outline-offset-2 hover:bg-paper-shade";

export function CreateNewEntryModal() {
  const dispatch = useAppDispatch();
  const router = useRouter();
  const modal = useAppSelector(selectModal);

  return (
    <>
      <Dialog.Title
        as="h3"
        className="px-[22px] pb-4 pt-6 font-print text-[28px] leading-[30px]"
      >
        Create New Entry
      </Dialog.Title>
      <div>
        {currentPrompt.value && (
          <button
            type="button"
            onClick={() => {
              router.push(`/prompt/${currentPrompt.value?.id}`);
              dispatch(setModal({ ...modal, isVisible: false }));
            }}
            className={rowClasses}
          >
            <DocumentTextIcon
              className="h-[22px] w-[22px]"
              aria-hidden="true"
            />
            This Prompt
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            router.push("/prompt/random");
            dispatch(setModal({ ...modal, isVisible: false }));
          }}
          className={rowClasses}
        >
          <DiceIcon
            className="h-[22px] w-[22px] fill-current"
            aria-hidden="true"
          />
          Random Prompt
        </button>
        <button
          type="button"
          onClick={() => {
            router.push("/new");
            dispatch(setModal({ ...modal, isVisible: false }));
          }}
          className={rowClasses}
        >
          <DocumentIcon className="h-[22px] w-[22px]" aria-hidden="true" />
          No Prompt
        </button>
      </div>
    </>
  );
}
