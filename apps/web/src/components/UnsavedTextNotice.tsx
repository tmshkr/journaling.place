import { useEffect, useRef } from "react";
import { getOtherUser, useSession } from "src/services/authClient";
import { forgetUnsaved } from "src/services/unsaved";
import { useAppDispatch, useAppSelector } from "src/store";
import { askToDiscard, selectLogout } from "src/store/logout";
import { selectHasFailedSave } from "src/store/network";

const buttonStyle = "flex-none font-medium text-pen underline";

/**
 * Tells that this tab still has text of its account, though another one has
 * signed in, and offers to give the text up. The tab changes over by itself once
 * the text is stored or given up.
 */
export function UnsavedTextNotice() {
  const dispatch = useAppDispatch();
  const { user } = useSession();
  const hasFailedSave = useAppSelector(selectHasFailedSave);
  const { isAskingToDiscard } = useAppSelector(selectLogout);
  const firstButton = useRef<HTMLButtonElement>(null);
  const isShown = hasFailedSave || isAskingToDiscard;

  // The next text has to be asked about again.
  useEffect(() => () => void dispatch(askToDiscard(false)), []);
  // The button that was clicked is gone, and "Log Out" is far away.
  useEffect(() => {
    if (isAskingToDiscard) firstButton.current?.focus();
  }, [isAskingToDiscard]);

  // Most texts are stored within a second.
  if (!isShown) return null;
  return (
    <div
      role="alert"
      data-test="unsaved-text-of-account"
      className="flex flex-wrap items-center gap-x-5 gap-y-2 bg-paper-shade px-[22px] py-3 text-sm [overflow-wrap:anywhere] md:px-10"
    >
      <p className="min-w-0 flex-1 basis-64">
        {isAskingToDiscard ? (
          <>
            Discard the text of {user?.email} that isn&apos;t saved? It
            can&apos;t be brought back.
          </>
        ) : (
          <>
            This tab has text of {user?.email} that can&apos;t be saved yet, and{" "}
            {getOtherUser()?.email} is signed in now. The app goes on trying to
            save the text on this device, and then changes to the other account.
            Until then you can copy the text, but not edit it.
          </>
        )}
      </p>
      {isAskingToDiscard && (
        <button
          ref={firstButton}
          type="button"
          onClick={() => dispatch(askToDiscard(false))}
          className={buttonStyle}
        >
          Keep the text
        </button>
      )}
      <button
        type="button"
        onClick={() =>
          isAskingToDiscard ? forgetUnsaved() : dispatch(askToDiscard(true))
        }
        className={buttonStyle}
      >
        Discard the text
      </button>
    </div>
  );
}
