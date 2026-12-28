import Link from "next/link";
import { useRouter } from "next/router";
import { useSession } from "src/services/authClient";
import { useAppDispatch, useAppSelector } from "src/store";
import {
  dismissLogoutFailure,
  type LogoutState,
  selectLogout,
} from "src/store/logout";

const linkStyle = "font-medium text-pen underline";
const noticeStyle = "bg-paper-shade px-[22px] py-3 text-sm md:px-10";

const failures: Record<NonNullable<LogoutState["failure"]>, string> = {
  offline:
    "You couldn't be logged out, because there is no connection. You're still logged in, and nothing was changed. Please try again once you're online.",
  server:
    "You couldn't be logged out, because the server couldn't be reached. You're still logged in, and nothing was changed. Please try again.",
};

/** Tells on every page if the session has expired, or logging out failed. */
export function SessionNotices() {
  const dispatch = useAppDispatch();
  const { asPath } = useRouter();
  const { status } = useSession();
  const { failure } = useAppSelector(selectLogout);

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
      {failure && (
        <div
          role="alert"
          data-test="logout-failed"
          className={`flex flex-wrap items-center gap-x-5 gap-y-2 ${noticeStyle}`}
        >
          <p className="min-w-0 flex-1 basis-64 text-error">
            {failures[failure]}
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
