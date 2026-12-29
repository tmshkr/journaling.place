import { clsx } from "clsx";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { getOtherUser, useSession } from "src/services/authClient";
import { forgetUnsaved } from "src/services/unsaved";
import { useAppDispatch, useAppSelector } from "src/store";
import { askToDiscard, selectLogout } from "src/store/logout";
import { selectHasFailedSave } from "src/store/network";

const buttonStyle = "text-left font-medium text-pen underline";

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
  const keepButton = useRef<HTMLButtonElement>(null);
  const isShown = hasFailedSave || isAskingToDiscard;

  // The next text has to be asked about again.
  useEffect(() => () => void dispatch(askToDiscard(false)), []);
  // The button that was clicked is gone, and "Log Out" is far away.
  useEffect(() => {
    if (isAskingToDiscard) keepButton.current?.focus();
  }, [isAskingToDiscard]);

  // Most texts are stored within a second.
  if (!isShown) return null;
  return (
    <div
      role="alert"
      data-test="unsaved-text-of-account"
      className="bg-paper-shade px-[22px] py-3 text-sm [overflow-wrap:anywhere] md:px-10"
    >
      {/* The longer text keeps its room, so that the buttons don't move. */}
      <div className="mb-2 grid">
        <p
          className={clsx("[grid-area:1/1]", isAskingToDiscard && "invisible")}
        >
          This tab has text of {user?.email} that can&apos;t be saved yet, and{" "}
          {getOtherUser()?.email} is signed in now. The app goes on trying to
          save the text on this device, and then changes to the other account.
          Until then you can copy the text, but not edit it.
        </p>
        {isAskingToDiscard && (
          <p className="[grid-area:1/1]">
            Discard the text of {user?.email} that isn&apos;t saved? It
            can&apos;t be brought back.
          </p>
        )}
      </div>
      {/* "Keep the text" takes the place of the button that was clicked, and
          covers it, so a second click or tap there never discards anything. */}
      <div className="grid w-max grid-cols-2 gap-x-5">
        {isAskingToDiscard ? (
          <>
            <button
              key="keep"
              ref={keepButton}
              type="button"
              onClick={({ detail }) => {
                // The second click of a double click would close the question.
                if (detail < 2) dispatch(askToDiscard(false));
              }}
              onKeyDown={ignoreHeldKey}
              className={buttonStyle}
            >
              Keep the text
            </button>
            <button
              key="discard"
              type="button"
              onClick={forgetUnsaved}
              onKeyDown={ignoreHeldKey}
              className={buttonStyle}
            >
              Discard the text
            </button>
          </>
        ) : (
          <button
            key="ask"
            type="button"
            onClick={() => dispatch(askToDiscard(true))}
            className={buttonStyle}
          >
            Discard the text
          </button>
        )}
      </div>
    </div>
  );
}

/** A key that is still held from the button before doesn't press this one. */
function ignoreHeldKey(event: KeyboardEvent) {
  if (event.repeat) event.preventDefault();
}
