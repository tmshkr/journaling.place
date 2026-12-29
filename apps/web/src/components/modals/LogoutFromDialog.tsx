import { useAppSelector } from "src/store";
import { selectLogout } from "src/store/logout";
import { LogoutButton } from "../LogoutButton";
import { logoutFailures } from "../logoutFailures";

/**
 * The way out of a dialog that can't be closed, below its row of buttons. What
 * the page says about logging out is behind the dialog, so this says it too.
 *
 * LogoutWarning opens in place of the dialog, and has the same width. This
 * button never leaves the left half, and "Log out anyway" never leaves the right
 * one there, so another click on this one can't land on it, whatever the font.
 */
export function LogoutFromDialog() {
  const { failure, isRunning } = useAppSelector(selectLogout);
  return (
    <>
      <div className="basis-full">
        {/* Half of the row, without half of the gap between the columns there. */}
        <LogoutButton className="btn-secondary max-w-[calc(50%-5px)] [overflow-wrap:anywhere]" />
      </div>
      {failure && (
        <p role="alert" className="basis-full text-sm leading-[21px] text-error">
          {logoutFailures[failure]}
        </p>
      )}
      {/* Screen readers don't read a button again when its name changes. */}
      <span aria-live="polite" className="sr-only">
        {isRunning && "Logging out…"}
      </span>
    </>
  );
}
