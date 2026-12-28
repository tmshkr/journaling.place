import { Dialog } from "@headlessui/react";
import { logout } from "src/services/auth";
import { useAppDispatch, useAppSelector } from "src/store";
import { selectLogout } from "src/store/logout";
import { setModal } from "src/store/modal";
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
      <div className="my-5 space-y-3 text-[15px] leading-6">
        {lost && <p className="text-error">{lost}</p>}
        {kept.map((text) => (
          <p key={text}>{text}</p>
        ))}
        {failure && (
          <p role="alert" className="text-error">
            You couldn&apos;t be logged out. You&apos;re still logged in, and
            nothing was changed. Please try again once you have a connection.
          </p>
        )}
      </div>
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
          Log out anyway
        </button>
      </div>
    </div>
  );
}
