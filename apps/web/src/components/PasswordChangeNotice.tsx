import Link from "next/link";
import { useAppSelector } from "src/store";
import { useSession } from "src/services/authClient";
import { dismissNotice } from "src/services/passwordChangeRecords";
import {
  passwordNotices,
  type PasswordNotice,
  selectPasswordChange,
} from "src/store/passwordChange";
import { saltText } from "src/services/serverSalt";

const linkStyle = "font-medium text-pen underline";

const dataTests: Record<PasswordNotice["status"], string> = {
  unknown: "password-change-unknown",
  unchanged: "password-change-failed",
  changed: "update-password-success",
};

// The password can't be recovered, so each says which one to use.
function textOf({ status, changes }: PasswordNotice) {
  switch (status) {
    case "unknown":
      return changes.length > 1
        ? "Your old password still works for now, but one of your password changes may still go through. Remember the old password and every new one that you tried."
        : "Your old password still works for now, but the password change may still go through. Remember both the old and the new password.";
    case "unchanged":
      // Another change may still go through, so it doesn't say for how long.
      return `This password change wasn't made, and your old password still works. ${changes[0].refusal?.reason}`;
    case "changed":
      return changes[0].isOneOfSeveral
        ? "Your password was changed to one of the new ones that you tried. To find out which, enter them as the current password in the settings. Use it from now on, also on your other devices."
        : "Your password was changed. Use the new one from now on, also on your other devices.";
  }
}

/**
 * Tells on every page which password is valid after a password change, until
 * the user dismisses it in one of the tabs.
 */
export function PasswordChangeNotice() {
  const { user } = useSession();
  const passwordChange = useAppSelector(selectPasswordChange);
  if (!user) return null;

  const notices = passwordNotices({
    ...passwordChange,
    userId: user.id,
    serverSalt: saltText(user),
  });
  return (
    <>
      {notices.map((notice) => (
        <Notice key={notice.status} notice={notice} />
      ))}
    </>
  );
}

function Notice({ notice }: { notice: PasswordNotice }) {
  const entryId = notice.changes[0].refusal?.entryId;
  const dismiss = () =>
    dismissNotice(notice).catch((error) =>
      console.error("Unable to dismiss the notice", error?.name)
    );
  return (
    <div
      role="alert"
      data-test={dataTests[notice.status]}
      className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-paper-shade px-[22px] py-3 text-sm md:px-10"
    >
      <p className="min-w-0 flex-1 basis-64">
        {textOf(notice)}
        {entryId && (
          <>
            {" "}
            <Link href={`/journal/${entryId}`} className={linkStyle}>
              Open the entry
            </Link>
          </>
        )}
      </p>
      <button
        type="button"
        data-test="dismiss-password-change"
        onClick={dismiss}
        className={`flex-none ${linkStyle}`}
      >
        Dismiss
      </button>
    </div>
  );
}
