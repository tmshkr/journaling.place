import Link from "next/link";
import { useRouter } from "next/router";
import { useSession } from "src/services/authClient";
import { useAppDispatch, useAppSelector } from "src/store";
import { dismissLogoutFailure, selectLogout } from "src/store/logout";
import { logoutFailures } from "./logoutFailures";

const linkStyle = "font-medium text-pen underline";
const noticeStyle = "bg-paper-shade px-[22px] py-3 text-sm md:px-10";

/**
 * Tells on every page if the session has expired, another account's text keeps
 * the entries from being opened, or logging out failed.
 */
export function SessionNotices() {
  const dispatch = useAppDispatch();
  const { asPath } = useRouter();
  const { status } = useSession();
  const { failure, isWaitingForOtherTab } = useAppSelector(selectLogout);

  return (
    <>
      {status === "expired" && (
        <p role="alert" data-test="session-expired" className={noticeStyle}>
          Your session has expired. What you write is saved on this device, and
          syncs once you{" "}
          <Link
            href={{ pathname: "/signin", query: { callbackURL: asPath } }}
            className={linkStyle}
          >
            sign in again
          </Link>
          .
        </p>
      )}
      {isWaitingForOtherTab && (
        <p role="alert" data-test="other-account-text" className={noticeStyle}>
          Another tab has text that isn&apos;t saved yet, from the account that
          was signed in before. Open that tab to save the text, or close it if
          you don&apos;t need the text. Your journal opens after that.
        </p>
      )}
      {failure && (
        <div
          role="alert"
          data-test="logout-failed"
          className={`flex flex-wrap items-center gap-x-5 gap-y-2 ${noticeStyle}`}
        >
          <p className="min-w-0 flex-1 basis-64 text-error">
            {logoutFailures[failure]}
          </p>
          <button
            type="button"
            onClick={() => dispatch(dismissLogoutFailure())}
            className={`flex-none ${linkStyle}`}
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
