import { logout } from "src/services/auth";
import { useAppSelector } from "src/store";
import { selectLogout } from "src/store/logout";

/** Logs the user out, with the warning if something isn't synced. */
export function LogoutButton({ className }: { className: string }) {
  const { isRunning } = useAppSelector(selectLogout);
  return (
    <button
      type="button"
      onClick={() => logout()}
      disabled={isRunning}
      className={className}
    >
      {isRunning ? "Logging out…" : "Log out"}
    </button>
  );
}
