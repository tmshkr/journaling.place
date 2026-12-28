import { Dialog } from "@headlessui/react";
import { logout } from "src/services/auth";
import { useAppDispatch, useAppSelector } from "src/store";
import { selectLogout } from "src/store/logout";
import { setModal } from "src/store/modal";
import { logoutFailures } from "../logoutFailures";
import { logoutWarningText } from "./logoutWarningText";

/** Asks before logging out while something is only on this device. */
export function LogoutWarning() {
  const dispatch = useAppDispatch();
  const { failure, isRunning, unsynced } = useAppSelector(selectLogout);
  if (!unsynced) return null;
  const { title, lost, kept } = logoutWarningText(unsynced);

  return (
    <div data-test="LogoutWarning">
      <Dialog.Title as="h3" className="font-print text-[28px] leading-[30px]">
        {title}
      </Dialog.Title>
      <Dialog.Description
        as="div"
        className="my-5 space-y-3 text-[15px] leading-6"
      >
        {lost.map((text) => (
          <p key={text} className="text-error">
            {text}
          </p>
        ))}
        {kept.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </Dialog.Description>
      {failure && (
        <p role="alert" className="mb-5 text-[15px] leading-6 text-error">
          {logoutFailures[failure]}
        </p>
      )}
      <div className="flex flex-wrap gap-2.5">
        {/* First, so that it has the focus when the dialog opens. */}
        <button
          type="button"
          onClick={() => dispatch(setModal({ isVisible: false }))}
          className="btn-primary"
        >
          Stay logged in
        </button>
        <button
          type="button"
          onClick={() => logout({ force: true })}
          disabled={isRunning}
          className="btn-secondary"
        >
          {isRunning ? "Logging out…" : "Log out anyway"}
        </button>
      </div>
      {/* Screen readers don't read a button again when its name changes. */}
      <p aria-live="polite" className="sr-only">
        {isRunning && "Logging out…"}
      </p>
    </div>
  );
}
