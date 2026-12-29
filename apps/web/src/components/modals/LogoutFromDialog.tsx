import { useAppSelector } from "src/store";
import { selectLogout } from "src/store/logout";
import { LogoutButton } from "../LogoutButton";
import { logoutFailures } from "../logoutFailures";

/**
 * The way out of a dialog that can't be closed, for its row of buttons. What the
 * page says about logging out is behind the dialog, so this says it too.
 */
export function LogoutFromDialog() {
  const { failure, isRunning } = useAppSelector(selectLogout);
  return (
    <>
      <LogoutButton className="btn-secondary" />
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
