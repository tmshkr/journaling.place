import {
  type ComponentType,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Dialog } from "@headlessui/react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { clsx } from "clsx";
import Link from "next/link";
import { flushSync } from "react-dom";
import type { VersionToReview } from "src/services/sync/review";
import { useAppDispatch } from "src/store";
import { setModal } from "src/store/modal";
import { useSetAside } from "src/store/setAside";
import { ignoreHeldKey } from "src/utils/ignoreHeldKey";
import { useHasMoreBelow } from "src/utils/useHasMoreBelow";
import { useMediaQuery } from "src/utils/useMediaQuery";
import { EarlierPassword } from "./EarlierPassword";
import { ReviewChoices } from "./ReviewChoices";
import { ReviewTextPanel } from "./ReviewTextPanel";
import { reviewText } from "./reviewText";

// They bring RxDB and Quill along, which a visitor who isn't signed in doesn't
// need.
const loadAccount = () => import("src/services/sync/account");
const loadReadOnlyEntry = () => import("../ReadOnlyEntry");

// The same as the `sideways` variant in tailwind.config.js.
const SIDEWAYS = "(max-width: 767.98px) and (max-height: 480px)";

const CHANGED =
  "Something changed since this was shown, so nothing was done. This is how it is now.";
const STILL_LISTED =
  "The other version couldn't be cleared, so it's still listed.";
const GONE =
  "This version isn't here any more. You may have dealt with it in another tab.";

type EntryComponent = ComponentType<{ text: string }>;

/** What the dialog shows. The texts are only kept here, while it's open. */
type View =
  | { name: "loading" }
  | { name: "failed" }
  | { name: "version"; version: VersionToReview; ReadOnlyEntry: EntryComponent }
  /** The user's choice was carried out, or the version is gone. */
  | { name: "done"; message: string; newEntryId?: string };

type Account = Awaited<ReturnType<typeof loadAccount>>;
type ReviewChoice = Parameters<Account["discardVersion"]>[0];

/**
 * Shows the versions of entries that were set aside, one at a time beside the
 * entry's own text, and lets the user choose what becomes of each.
 */
export function ReviewVersions() {
  const dispatch = useAppDispatch();
  const versions = useSetAside();
  const [id, setId] = useState<string | undefined>(versions[0]?.id);
  const [view, setView] = useState<View>({ name: "loading" });
  const [message, setMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const isSideways = useMediaQuery(SIDEWAYS);
  /** Changes when something else is to be shown, or the dialog is closed. */
  const latestRequest = useRef(0);

  const position = versions.findIndex((version) => version.id === id);
  const others = versions.filter((version) => version.id !== id);

  async function show(nextId: string | undefined, nextMessage?: string) {
    const request = ++latestRequest.current;
    setId(nextId);
    setView({ name: "loading" });
    setMessage(nextMessage ?? null);
    try {
      const [{ loadVersion }, { ReadOnlyEntry }] = await Promise.all([
        loadAccount(),
        loadReadOnlyEntry(),
      ]);
      const version = nextId ? await loadVersion(nextId) : null;
      if (request !== latestRequest.current) return;
      if (version) return setView({ name: "version", version, ReadOnlyEntry });
      setMessage(null);
      setView({ name: "done", message: GONE });
    } catch (error) {
      if (request !== latestRequest.current) return;
      console.error("Unable to open a version", (error as Error)?.name);
      setView({ name: "failed" });
    }
  }

  useEffect(() => {
    show(id);
    return () => void latestRequest.current++;
  }, []);

  // The button that was pressed may be gone. Not to another button, which a key
  // that is still held would press.
  useEffect(() => {
    if (document.activeElement === document.body) title.current?.focus();
  }, [view]);

  // The dialog would focus its first button, which can be one of the pager's.
  useEffect(() => closeButton.current?.focus(), []);

  const close = () => dispatch(setModal({ isVisible: false }));

  /** Carries out what the user chose for the version that is shown. */
  async function choose(
    carryOut: (
      account: Account,
      choice: ReviewChoice
    ) => Promise<{ id?: string; isCleared: boolean } | void>,
    doneMessage: string
  ) {
    if (view.name !== "version") return;
    const request = latestRequest.current;
    const { version } = view;
    const pressed = document.activeElement as HTMLElement | null;
    setIsBusy(true);
    setMessage(null);
    try {
      const result = await carryOut(await loadAccount(), {
        id: version.id,
        shown: version.entry,
      });
      if (request !== latestRequest.current) return;
      setView({
        name: "done",
        message:
          result?.isCleared === false
            ? `${doneMessage} ${STILL_LISTED}`
            : doneMessage,
        newEntryId: result?.id,
      });
    } catch (error) {
      if (request !== latestRequest.current) return;
      const { name } = error as Error;
      if (name === "ChangedMeanwhileError") return show(version.id, CHANGED);
      console.error("Unable to carry out the choice", name);
      // At once, because a button that is disabled can't be focused.
      flushSync(() => {
        setMessage("That didn't work. Please try again.");
        setIsBusy(false);
      });
      pressed?.focus();
    } finally {
      setIsBusy(false);
    }
  }

  // The keys keep both, and the focus, when the phone is turned.
  const closeIcon = (
    <button
      key="close"
      ref={closeButton}
      type="button"
      onClick={close}
      onKeyDown={ignoreHeldKey}
      className="-mr-3 -mt-2 grid h-11 w-11 flex-none place-items-center rounded-md text-ink-muted hover:text-ink"
    >
      <span className="sr-only">Close</span>
      <XMarkIcon className="h-6 w-6" aria-hidden="true" />
    </button>
  );
  const pager = versions.length > 1 && position >= 0 && view.name !== "done" && (
    <div
      key="pager"
      className="flex basis-full flex-wrap items-center gap-x-5 text-sm max-md:-my-2 sideways:basis-auto"
    >
      <p className="text-ink-muted">
        {position + 1} of {versions.length}
      </p>
      <PagerButton
        onClick={() => show(versions[position - 1].id)}
        disabled={position === 0 || isBusy}
      >
        Previous
      </PagerButton>
      <PagerButton
        onClick={() => show(versions[position + 1].id)}
        disabled={position === versions.length - 1 || isBusy}
      >
        Next
      </PagerButton>
    </div>
  );

  return (
    <div
      data-test="ReviewVersions"
      className="flex max-h-[max(400px,calc(100dvh-88px))] flex-col gap-4 short:gap-3 short:max-h-[max(400px,calc(100dvh-64px))] sideways:max-h-[calc(100dvh-64px)] sideways:gap-2"
    >
      <div className="flex flex-wrap items-start gap-x-4">
        <Dialog.Title
          as="h3"
          ref={title}
          tabIndex={-1}
          className="min-w-0 flex-1 font-print text-[28px] leading-[30px] outline-none"
        >
          Another version
        </Dialog.Title>
        {/* Tab has to reach them in the order in which they're drawn. */}
        {isSideways ? [pager, closeIcon] : [closeIcon, pager]}
      </div>

      {/* Always there, because screen readers only tell of changes in it. */}
      <p
        aria-live="polite"
        data-test="review-message"
        className={clsx(
          "text-[15px] leading-6 empty:hidden",
          view.name !== "done" && "text-error"
        )}
      >
        {view.name === "done" ? view.message : message}
      </p>

      {view.name === "loading" && (
        <p className="text-[15px] leading-6 text-ink-muted">Opening…</p>
      )}
      {view.name === "failed" && (
        <>
          <p role="alert" className="text-[15px] leading-6 text-error">
            This version couldn&apos;t be opened.
          </p>
          <div>
            <button
              type="button"
              onClick={() => show(id)}
              className="btn-primary"
            >
              Try again
            </button>
          </div>
        </>
      )}
      {view.name === "version" && (
        <Version
          // Asks again about discarding when another one is shown.
          key={view.version.id}
          {...view}
          hasMessage={!!message}
          isBusy={isBusy}
          onUse={() =>
            choose(
              (account, choice) => account.useThisVersion(choice),
              "The entry has this version now."
            )
          }
          onSaveAsNew={() =>
            choose(
              (account, choice) => account.saveAsNewEntry(choice),
              "This version is an entry of its own now."
            )
          }
          onDiscard={() =>
            choose(
              (account, choice) => account.discardVersion(choice),
              "The version was discarded."
            )
          }
          onUnlocked={() => show(view.version.id)}
        />
      )}
      {view.name === "done" && (
        <div className="flex flex-wrap items-center gap-2.5">
          {others.length > 0 && (
            <button
              type="button"
              onClick={() => show(others[0].id)}
              onKeyDown={ignoreHeldKey}
              className="btn-primary"
            >
              Next version
            </button>
          )}
          <button
            type="button"
            onClick={close}
            onKeyDown={ignoreHeldKey}
            className={others.length ? "btn-secondary" : "btn-primary"}
          >
            Done
          </button>
          {view.newEntryId && (
            <Link
              href={`/journal/${view.newEntryId}`}
              onClick={close}
              className="ml-2 text-[15px] font-medium text-pen underline"
            >
              Open the new entry
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function PagerButton({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="min-h-[44px] font-medium text-pen underline disabled:text-ink-muted disabled:no-underline"
    >
      {children}
    </button>
  );
}

interface VersionProps {
  version: VersionToReview;
  ReadOnlyEntry: EntryComponent;
  /** A message above the version already takes some of a phone's height. */
  hasMessage: boolean;
  isBusy: boolean;
  onUse: () => Promise<void>;
  onSaveAsNew: () => Promise<void>;
  onDiscard: () => Promise<void>;
  onUnlocked: () => void;
}

/**
 * On a phone the choices scroll along with the texts, and so come into view
 * only after both of them. On a wide screen the texts are beside each other,
 * and the choices stay below.
 */
function Version({
  version,
  ReadOnlyEntry,
  hasMessage,
  onUnlocked,
  ...choices
}: VersionProps) {
  const { entry, prompt, isSameText } = version;
  const { description, hint, discardQuestion, useQuestion } =
    reviewText(version);
  const scroller = useRef<HTMLDivElement>(null);
  const hasMore = useHasMoreBelow(scroller);
  // The same text twice would only look like a choice.
  const isEntryShown = !!entry && !isSameText;
  /** Some of both has to be in view at once, however wide the font is. */
  const areBothTextsShown = isEntryShown && version.problem !== "locked";

  return (
    <>
      {/* The padding keeps the focus outlines from being cut off. */}
      <div
        ref={scroller}
        className="-m-1 min-h-0 flex-1 overflow-y-auto p-1 md:flex md:flex-col md:overflow-visible"
      >
        <div className="flex flex-col gap-3 md:-m-1 md:min-h-0 md:flex-1 md:gap-4 md:overflow-y-auto md:p-1">
          <Dialog.Description
            className={clsx(
              "text-sm leading-[21px] md:text-[15px] md:leading-6",
              // After the texts, like the prompt, where the height is only
              // enough for them.
              hasMessage ? "max-md:order-1" : areBothTextsShown && "short:order-1"
            )}
          >
            {description}
          </Dialog.Description>
          {prompt && (
            // After the texts on a phone, so that it doesn't push them away.
            <p className="font-print text-xl leading-6 [overflow-wrap:anywhere] max-md:order-1">
              {prompt.text}
            </p>
          )}
          <div
            className={clsx(
              "grid gap-3",
              isEntryShown && "sideways:grid-cols-2 md:grid-cols-2"
            )}
          >
            <ReviewTextPanel
              name="The other version"
              typedAt={version.typedAt}
              dataTest="review-version"
              isLow={areBothTextsShown}
              hasMessage={hasMessage}
            >
              {version.text !== null ? (
                <ReadOnlyEntry text={version.text} />
              ) : version.problem === "locked" ? (
                <EarlierPassword onUnlocked={onUnlocked} />
              ) : (
                <p className="text-sm leading-[21px]">
                  This version can&apos;t be decrypted, although its password is
                  known. It can only be discarded.
                </p>
              )}
            </ReviewTextPanel>
            {isEntryShown && (
              <ReviewTextPanel
                name="The entry now"
                typedAt={entry.typedAt}
                dataTest="review-entry"
                isLow
                hasMessage={hasMessage}
              >
                {entry.text !== null ? (
                  <ReadOnlyEntry text={entry.text} />
                ) : (
                  <p className="text-sm leading-[21px]">
                    This text can&apos;t be decrypted.
                  </p>
                )}
              </ReviewTextPanel>
            )}
          </div>
        </div>
        <ReviewChoices
          canUse={version.canUse}
          canSaveAsNew={
            version.text !== null && (!isSameText || !!entry?.isPending)
          }
          isNothingLost={isSameText && !entry?.isPending}
          {...{ hint, discardQuestion, useQuestion }}
          {...choices}
        />
      </div>
      {/* Keeps its place, or the choices would move while scrolling. */}
      <p
        aria-hidden="true"
        className={clsx(
          "-my-2 flex-none text-center text-sm leading-[21px] text-ink-muted md:hidden",
          !hasMore && "invisible"
        )}
      >
        Scroll down to choose ↓
      </p>
    </>
  );
}
