import { type ReactNode, type Ref, useId, useRef, useState } from "react";
import { clsx } from "clsx";
import { flushSync } from "react-dom";
import { ignoreHeldKey } from "src/utils/ignoreHeldKey";

interface ReviewChoicesProps {
  canUse: boolean;
  canSaveAsNew: boolean;
  /** The entry has the same text, so clearing the version needs no question. */
  isNothingLost: boolean;
  hint: string;
  discardQuestion: string;
  useQuestion: string;
  isBusy: boolean;
  onUse: () => Promise<void>;
  onSaveAsNew: () => Promise<void>;
  onDiscard: () => Promise<void>;
}

// Each is a place in the grid: a row on a phone, and a column on a wide screen.
// Buttons in the same place cover each other, and always have the same size.
const FIRST = "col-start-1 row-start-2";
const SECOND = "col-start-1 row-start-3 sm:col-start-2 sm:row-start-2";
const LAST = "col-start-1 row-start-4 sm:col-start-4 sm:row-start-2";
const TEXT = "col-start-1 row-start-1 sm:col-span-full";
/** On a phone, a text also takes the place of a first button that is hidden. */
const TALL_TEXT = `${TEXT} row-end-3 self-end sm:row-end-2`;

/**
 * What the user can do with the version. Both choices that lose a text ask once
 * more, without moving anything. The button that changes nothing covers the one
 * that was pressed, so a second click or tap there does no harm, and the one
 * that confirms is in the place of another.
 */
export function ReviewChoices({
  canUse,
  canSaveAsNew,
  isNothingLost,
  hint,
  discardQuestion,
  useQuestion,
  isBusy,
  onUse,
  onSaveAsNew,
  onDiscard,
}: ReviewChoicesProps) {
  const [asking, setAsking] = useState<"use" | "discard" | null>(null);
  const useButton = useRef<HTMLButtonElement>(null);
  const keepTextButton = useRef<HTMLButtonElement>(null);
  const discardButton = useRef<HTMLButtonElement>(null);
  const keepVersionButton = useRef<HTMLButtonElement>(null);
  const questionId = useId();

  // At once, because a button that is hidden can't be focused.
  function ask(about: "use" | "discard") {
    flushSync(() => setAsking(about));
    (about === "use" ? keepTextButton : keepVersionButton).current?.focus();
  }

  function keep() {
    flushSync(() => setAsking(null));
    (asking === "use" ? useButton : discardButton).current?.focus();
  }

  if (isNothingLost) {
    return (
      <div className="flex flex-none flex-col gap-3 pt-3 md:pt-4">
        <p className="text-sm leading-[21px]">{hint}</p>
        <div className="grid sm:flex">
          <ChoiceButton
            isShown
            onClick={onDiscard}
            disabled={isBusy}
            className="btn-primary"
          >
            Clear the other version
          </ChoiceButton>
        </div>
      </div>
    );
  }

  const isAsking = asking !== null;
  return (
    <div className="grid flex-none gap-2.5 pt-3 text-sm leading-[21px] sm:grid-cols-[auto_auto_1fr_auto] md:pt-4">
      <p
        className={clsx(
          canSaveAsNew ? TEXT : TALL_TEXT,
          isAsking && "invisible"
        )}
      >
        {hint}
      </p>
      {canUse && (
        <p
          id={`${questionId}-use`}
          className={clsx(TALL_TEXT, asking !== "use" && "invisible")}
        >
          {useQuestion}
        </p>
      )}
      <p
        id={`${questionId}-discard`}
        // Without a second button, the one that confirms is in the first place.
        className={clsx(
          canUse ? TALL_TEXT : TEXT,
          asking !== "discard" && "invisible"
        )}
      >
        {discardQuestion}
      </p>

      {canSaveAsNew && (
        <ChoiceButton
          isShown={!isAsking}
          onClick={onSaveAsNew}
          disabled={isBusy}
          className={clsx(FIRST, "btn-primary")}
        >
          Save as a new entry
        </ChoiceButton>
      )}
      {canUse && (
        <>
          <ChoiceButton
            buttonRef={useButton}
            isShown={!isAsking}
            onClick={() => ask("use")}
            disabled={isBusy}
            className={clsx(SECOND, "btn-secondary")}
          >
            Use this version
          </ChoiceButton>
          <ChoiceButton
            buttonRef={keepTextButton}
            isShown={asking === "use"}
            onClick={keep}
            disabled={isBusy}
            describedBy={`${questionId}-use`}
            className={clsx(SECOND, "btn-primary")}
          >
            Keep the text
          </ChoiceButton>
          <ChoiceButton
            isShown={asking === "use"}
            onClick={onUse}
            disabled={isBusy}
            className={clsx(LAST, "btn-secondary")}
          >
            Replace the text
          </ChoiceButton>
        </>
      )}
      <ChoiceButton
        isShown={asking === "discard"}
        onClick={onDiscard}
        disabled={isBusy}
        className={clsx(canUse ? SECOND : FIRST, "btn-secondary")}
      >
        Discard for good
      </ChoiceButton>
      <ChoiceButton
        buttonRef={discardButton}
        isShown={!isAsking}
        onClick={() => ask("discard")}
        disabled={isBusy}
        className={clsx(LAST, "btn-secondary")}
      >
        Discard
      </ChoiceButton>
      <ChoiceButton
        buttonRef={keepVersionButton}
        isShown={asking === "discard"}
        onClick={keep}
        disabled={isBusy}
        describedBy={`${questionId}-discard`}
        className={clsx(LAST, "btn-primary")}
      >
        Keep it
      </ChoiceButton>
    </div>
  );
}

function ChoiceButton({
  buttonRef,
  isShown,
  onClick,
  disabled,
  describedBy,
  className,
  children,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  isShown: boolean;
  onClick: () => void;
  disabled: boolean;
  describedBy?: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      onClick={({ detail }) => {
        // The second click of a double click was meant for the one before.
        if (detail < 2) onClick();
      }}
      onKeyDown={ignoreHeldKey}
      disabled={disabled}
      aria-describedby={describedBy}
      className={clsx(className, !isShown && "invisible")}
    >
      {children}
    </button>
  );
}
