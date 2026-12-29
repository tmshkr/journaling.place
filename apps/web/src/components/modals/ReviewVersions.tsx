import {
  type ComponentType,
  type FormEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Dialog } from "@headlessui/react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { clsx } from "clsx";
import Link from "next/link";
import { flushSync } from "react-dom";
import dayjs from "src/lib/dayjs";
import type { VersionToReview } from "src/services/sync/review";
import { useAppDispatch } from "src/store";
import { setModal } from "src/store/modal";
import { useSetAside } from "src/store/setAside";
import { ignoreHeldKey } from "src/utils/ignoreHeldKey";
import { reviewText } from "./reviewText";

// They bring RxDB and Quill along, which a visitor who isn't signed in doesn't
// need.
const loadAccount = () => import("src/services/sync/account");
const loadReadOnlyEntry = () => import("../ReadOnlyEntry");

const CHANGED =
  "Something changed since this was shown, so nothing was done. This is how it is now.";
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

  const close = () => dispatch(setModal({ isVisible: false }));

  /** Carries out what the user chose for the version that is shown. */
  async function choose(
    carryOut: (
      account: Account,
      choice: ReviewChoice
    ) => Promise<string | void>,
    doneMessage: string
  ) {
    if (view.name !== "version") return;
    const request = latestRequest.current;
    const { version } = view;
    setIsBusy(true);
    setMessage(null);
    try {
      const newEntryId = await carryOut(await loadAccount(), {
        id: version.id,
        shown: version.entry,
      });
      if (request !== latestRequest.current) return;
      setView({
        name: "done",
        message: doneMessage,
        newEntryId: newEntryId ?? undefined,
      });
    } catch (error) {
      if (request !== latestRequest.current) return;
      const { name } = error as Error;
      if (name === "ChangedMeanwhileError") return show(version.id, CHANGED);
      console.error("Unable to carry out the choice", name);
      setMessage("That didn't work. Please try again.");
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div
      data-test="ReviewVersions"
      className="flex max-h-[max(400px,calc(100dvh-88px))] flex-col gap-4"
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
        {/* First, so that it has the focus when the dialog opens. */}
        <button
          type="button"
          onClick={close}
          onKeyDown={ignoreHeldKey}
          className="-mr-3 -mt-2 grid h-11 w-11 flex-none place-items-center rounded-md text-ink-muted hover:text-ink"
        >
          <span className="sr-only">Close</span>
          <XMarkIcon className="h-6 w-6" aria-hidden="true" />
        </button>
        {versions.length > 1 && position >= 0 && view.name !== "done" && (
          <div className="flex basis-full flex-wrap items-center gap-x-5 text-sm">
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
        )}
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
  isBusy: boolean;
  onUse: () => void;
  onSaveAsNew: () => void;
  onDiscard: () => void;
  onUnlocked: () => void;
}

function Version({
  version,
  ReadOnlyEntry,
  isBusy,
  onUse,
  onSaveAsNew,
  onDiscard,
  onUnlocked,
}: VersionProps) {
  const { entry, prompt } = version;
  const { description, hint, question } = reviewText(version);

  return (
    <>
      {/* The padding keeps the focus outlines from being cut off. */}
      <div className="-m-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1">
        <Dialog.Description className="text-[15px] leading-6">
          {description}
        </Dialog.Description>
        {prompt && (
          <p className="font-print text-xl leading-6 [overflow-wrap:anywhere]">
            {prompt.text}
          </p>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <TextPanel
            name="This version"
            typedAt={version.typedAt}
            dataTest="review-version"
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
          </TextPanel>
          {entry && (
            <TextPanel
              name="The entry now"
              typedAt={entry.typedAt}
              dataTest="review-entry"
            >
              {entry.text !== null ? (
                <ReadOnlyEntry text={entry.text} />
              ) : (
                <p className="text-sm leading-[21px]">
                  This text can&apos;t be decrypted.
                </p>
              )}
            </TextPanel>
          )}
        </div>
      </div>
      <Choices
        canUse={version.canUse}
        canSaveAsNew={version.text !== null}
        {...{ hint, question, isBusy, onUse, onSaveAsNew, onDiscard }}
      />
    </>
  );
}

function TextPanel({
  name,
  typedAt,
  dataTest,
  children,
}: {
  name: string;
  typedAt: number;
  dataTest: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <h4 id={headingId} className="text-sm text-ink-muted">
        <span className="font-semibold text-ink">{name}</span>
        {" · "}
        {dayjs(typedAt).format("MMM D, YYYY h:mm A")}
      </h4>
      <div
        role="group"
        aria-labelledby={headingId}
        // Scrolls by itself, also with the keyboard.
        tabIndex={0}
        data-test={dataTest}
        // Lower on a phone, so that the entry's text can be seen below.
        className="max-h-[30vh] flex-1 md:max-h-[45vh] overflow-y-auto rounded-md border border-rule px-4 py-3"
      >
        {children}
      </div>
    </section>
  );
}

/** Asks for the password of versions that no key on this device decrypts. */
function EarlierPassword({ onUnlocked }: { onUnlocked: () => void }) {
  const inputId = useId();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isChecking, setIsChecking] = useState(false);

  async function check(event: FormEvent) {
    event.preventDefault();
    if (!password) return setError("You must provide the password.");
    setIsChecking(true);
    setError("");
    try {
      const { unlockVersions } = await loadAccount();
      if (await unlockVersions(password)) return onUnlocked();
      setError("None of these versions was written with this password.");
    } catch (reason) {
      console.error("Unable to check the password", (reason as Error)?.name);
      setError("Your password couldn't be checked. Please try again.");
    }
    setIsChecking(false);
  }

  return (
    <form onSubmit={check} className="flex flex-col gap-3">
      <p className="text-sm leading-[21px]">
        To read it, enter the password that you used when you wrote it.
      </p>
      <div>
        <label htmlFor={inputId} className="text-sm text-ink-muted">
          Earlier password
        </label>
        <input
          id={inputId}
          type="password"
          autoComplete="off"
          value={password}
          onChange={({ target }) => setPassword(target.value)}
          aria-invalid={!!error}
          aria-describedby={`${inputId}-error`}
          className="field mt-0.5"
        />
      </div>
      <p
        id={`${inputId}-error`}
        role="alert"
        className="text-sm leading-[21px] text-error empty:hidden"
      >
        {error}
      </p>
      <div>
        <button type="submit" disabled={isChecking} className="btn-primary">
          Show the text
        </button>
      </div>
    </form>
  );
}

interface ChoicesProps {
  canUse: boolean;
  canSaveAsNew: boolean;
  hint: string;
  question: string;
  isBusy: boolean;
  onUse: () => void;
  onSaveAsNew: () => void;
  onDiscard: () => void;
}

/**
 * What the user can do with the version. Discarding it asks once more, without
 * moving anything: "Keep it" covers "Discard", so a second click or tap there
 * changes nothing, and the button that confirms is in the place of the first.
 */
function Choices({
  canUse,
  canSaveAsNew,
  hint,
  question,
  isBusy,
  onUse,
  onSaveAsNew,
  onDiscard,
}: ChoicesProps) {
  const [isAsking, setIsAsking] = useState(false);
  const discardButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);

  // At once, because a button that is hidden can't be focused.
  function ask() {
    flushSync(() => setIsAsking(true));
    keepButton.current?.focus();
  }

  function keep() {
    flushSync(() => setIsAsking(false));
    discardButton.current?.focus();
  }

  return (
    <div className="flex flex-none flex-col gap-3">
      <div className="grid text-sm leading-[21px]">
        <p className={clsx("[grid-area:1/1]", isAsking && "invisible")}>
          {hint}
        </p>
        <p
          aria-hidden={!isAsking}
          className={clsx("[grid-area:1/1]", !isAsking && "invisible")}
        >
          {question}
        </p>
      </div>
      <div className="grid gap-2.5 sm:flex">
        <Place>
          {canUse && (
            <ChoiceButton
              isShown={!isAsking}
              onClick={onUse}
              disabled={isBusy}
              className="btn-primary"
            >
              Use this version
            </ChoiceButton>
          )}
          <ChoiceButton
            isShown={isAsking}
            onClick={onDiscard}
            disabled={isBusy}
            className="btn-secondary"
          >
            Discard for good
          </ChoiceButton>
        </Place>
        {canSaveAsNew && (
          <Place>
            <ChoiceButton
              isShown={!isAsking}
              onClick={onSaveAsNew}
              disabled={isBusy}
              className={canUse ? "btn-secondary" : "btn-primary"}
            >
              Save as a new entry
            </ChoiceButton>
          </Place>
        )}
        <Place className="sm:ml-auto">
          <ChoiceButton
            buttonRef={discardButton}
            isShown={!isAsking}
            onClick={ask}
            disabled={isBusy}
            className="btn-secondary"
          >
            Discard
          </ChoiceButton>
          <ChoiceButton
            buttonRef={keepButton}
            isShown={isAsking}
            onClick={keep}
            disabled={isBusy}
            className="btn-primary"
          >
            Keep it
          </ChoiceButton>
        </Place>
      </div>
    </div>
  );
}

/** Where one button takes the place of another, with the same size. */
function Place({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return <div className={clsx("grid", className)}>{children}</div>;
}

function ChoiceButton({
  buttonRef,
  isShown,
  onClick,
  disabled,
  className,
  children,
}: {
  buttonRef?: Ref<HTMLButtonElement>;
  isShown: boolean;
  onClick: () => void;
  disabled: boolean;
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
      className={clsx(className, "[grid-area:1/1]", !isShown && "invisible")}
    >
      {children}
    </button>
  );
}
