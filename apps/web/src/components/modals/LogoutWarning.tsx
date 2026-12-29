import { Dialog } from "@headlessui/react";
import { logout } from "src/services/auth";
import { useAppDispatch, useAppSelector } from "src/store";
import { closeLogoutWarning, selectLogout } from "src/store/logout";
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
      {/* Two halves, which the buttons never leave: a long name takes more
          lines, and even breaks inside a word if the text is enlarged. Each
          "Log out" that opens this has a maximum width that keeps it in the left
          half of the screen (LogoutFromDialog.tsx, AppShell.tsx,
          other-account.tsx), so a second click there can't land on "Log out
          anyway". */}
      <div className="grid grid-cols-2 gap-x-2.5 [overflow-wrap:anywhere] [text-wrap:balance]">
        {/* First, so that it has the focus when the dialog opens. */}
        <button
          type="button"
          onClick={() => dispatch(closeLogoutWarning())}
          className="btn-primary justify-self-start max-sm:!px-3"
        >
          Stay logged in
        </button>
        <button
          type="button"
          onClick={() => logout({ force: true })}
          disabled={isRunning}
          className="btn-secondary justify-self-end max-sm:!px-3"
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
