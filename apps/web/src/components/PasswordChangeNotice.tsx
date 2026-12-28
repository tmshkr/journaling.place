import Link from "next/link";
import { useAppDispatch, useAppSelector } from "src/store";
import {
  type PasswordChange,
  selectPasswordChange,
  setPasswordChange,
} from "src/store/passwordChange";

const linkStyle = "font-medium text-pen underline";

// The password can't be recovered, so each says which one to use.
const notices: Partial<
  Record<PasswordChange["status"], { text: string; dataTest: string }>
> = {
  unknown: {
    text: "It isn't known yet whether your password was changed. The app finds out once you're connected. Until then, remember both the old and the new password.",
    dataTest: "password-change-unknown",
  },
  changed: {
    text: "Your password was changed. Use the new one from now on, also on your other devices.",
    dataTest: "update-password-success",
  },
  unchanged: {
    text: "Your password wasn't changed. Go on using the old one.",
    dataTest: "password-change-failed",
  },
  changedElsewhere: {
    text: "Your password was already changed elsewhere, so it wasn't changed here. Use the one that you chose there.",
    dataTest: "password-changed-elsewhere",
  },
};

/** Tells how a password change ended, on every page, until it's dismissed. */
export function PasswordChangeNotice() {
  const dispatch = useAppDispatch();
  const change = useAppSelector(selectPasswordChange);
  const notice = change && notices[change.status];
  if (!notice) return null;

  const { status, reason, entryId } = change;
  return (
    <div
      // A new element for each, so that screen readers announce it.
      key={status}
      role="alert"
      data-test={notice.dataTest}
      className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-paper-shade px-[22px] py-3 text-sm md:px-10"
    >
      <p className="min-w-0 flex-1 basis-64">
        {notice.text} {status === "unchanged" && reason}
        {entryId && (
          <>
            {" "}
            <Link href={`/journal/${entryId}`} className={linkStyle}>
              Open the entry
            </Link>
          </>
        )}
      </p>
      {status !== "unknown" && (
        <button
          type="button"
          data-test="dismiss-password-change"
          onClick={() => dispatch(setPasswordChange(null))}
          className={`flex-none ${linkStyle}`}
        >
          Dismiss
        </button>
      )}
    </div>
  );
}
