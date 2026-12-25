import { useAppDispatch } from "src/store";
import { setModal } from "src/store/modal";
import { PlusIcon } from "@heroicons/react/24/outline";

export function FloatingActionButton() {
  const dispatch = useAppDispatch();
  const handleClick = () => {
    dispatch(setModal({ name: "CreateNewEntryModal", isVisible: true }));
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label="Create New Entry"
      className="fixed bottom-[18px] right-6 z-10 grid h-14 w-14 place-items-center rounded-full bg-button text-button-ink shadow-lg hover:opacity-90 md:bottom-10 md:right-[42px]"
    >
      <PlusIcon className="h-6 w-6" aria-hidden="true" />
    </button>
  );
}
