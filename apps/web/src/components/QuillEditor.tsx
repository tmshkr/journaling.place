import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import QuillMarkdown from "quilljs-markdown";
import { useQuery } from "react-query";
import {
  CalendarIcon,
  ArchiveBoxIcon,
  ArchiveBoxXMarkIcon,
} from "@heroicons/react/24/outline";
import { Tooltip } from "react-tooltip";
import "react-tooltip/dist/react-tooltip.css";
import "quilljs-markdown/dist/quilljs-markdown-common-style.css";

import { useAppSelector } from "src/store";
import { setLoading } from "src/store/loading";
import { selectIsLoggingOut, selectLogout } from "src/store/logout";
import { useSession } from "src/services/authClient";
import { type EntryState, openEntry } from "src/services/entryEditing";
import type { JournalCache } from "src/services/journal";
import { restoreEntry, trashEntry } from "src/services/sync/entries";
import { canStore, onReadyChange } from "src/services/sync/ready";
import dayjs from "src/lib/dayjs";
import Quill from "src/lib/quill";

import { OtherEntries } from "./OtherEntries";
import { FollowUpQuestion } from "./FollowUpQuestion";
import { modelQuote, parseConversation } from "src/services/entryConversation";

const Delta = Quill.import("delta");

export default function QuillEditor(props) {
  const { user, prompt, router, loading, dispatch, modal } = props;
  const { data: cache } = useQuery<JournalCache>({ queryKey: "journal" });
  const [entryId, setEntryId] = useState<string | undefined>(props.journal?.id);
  const [entryState, setEntryState] = useState<EntryState>("loading");
  const [statusFailed, setStatusFailed] = useState(false);
  const entryRef = useRef<ReturnType<typeof openEntry> | null>(null);
  // Undefined for a new entry until it's saved.
  const journal = entryId ? cache?.journalsById[entryId] : undefined;

  const quillRef: any = useRef(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef(prompt);
  const isLoggingOut = useAppSelector(selectIsLoggingOut);
  const { isWaitingForOtherTab } = useAppSelector(selectLogout);
  const { status } = useSession();
  const isJournalOpen = useSyncExternalStore(
    onReadyChange,
    canStore,
    () => false,
  );
  const isReadOnly =
    // What is typed while the user logs out could come too late to be stored.
    isLoggingOut ||
    // Nothing can be stored before the last account's keys are gone, which can
    // take for ever. SessionNotices says so.
    isWaitingForOtherTab ||
    // Nor without the journal, which now only opens after signing in again.
    (status === "expired" && !isJournalOpen) ||
    // The page changes to the other account's as soon as the text is stored, and
    // what is typed at that moment would be lost, or end up in that one's entry.
    status === "replaced";
  /** What decides whether the user can type. */
  const editingRef = useRef({ isEditable: false, isReadOnly: false });

  function updateEditing(change: Partial<typeof editingRef.current>) {
    editingRef.current = { ...editingRef.current, ...change };
    const { isEditable, isReadOnly } = editingRef.current;
    quillRef.current.enable(isEditable && !isReadOnly);
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!quillRef.current) {
      quillRef.current = new Quill("#editor", {
        modules: {
          toolbar: [
            [{ header: [1, 2, false] }],
            ["bold", "italic", "underline"],
            ["code-block"],
          ],
          keyboard: { bindings: { leaveModelQuote } },
        },
        placeholder: "Compose an epic...",
        theme: "snow", // or 'bubble'
      });
      new QuillMarkdown(quillRef.current);
      dispatch(setLoading({ ...loading, editor: false }));
    }

    if (!modal.isVisible) {
      quillRef.current.focus();
    }
  }, [user, router, prompt, modal]);

  // Updated in an effect, not while rendering, so that the last save of an
  // entry still sees that entry's prompt.
  useEffect(() => {
    promptRef.current = prompt;
  }, [prompt]);

  // Opens the page's entry. Its saves belong to it, even if they finish after
  // the user has moved on to another one.
  useEffect(() => {
    const quill: Quill = quillRef.current;
    let isShowing = false;

    const existingId: string | null = props.journal?.id ?? null;
    // Typing before the text is there would be lost.
    updateEditing({ isEditable: !existingId });
    quill.setText("");
    quill.history.clear();
    setStatusFailed(false);
    // Before it's opened, which can change it at once.
    setEntryState(existingId ? "loading" : "editable");

    const entry = openEntry({
      id: existingId,
      readEditor: () => ({
        plaintext: JSON.stringify(quill.getContents()),
        prompt: promptRef.current && {
          id: promptRef.current.id,
          text: promptRef.current.text,
        },
      }),
      showInEditor(plaintext) {
        isShowing = true;
        showContents(quill, plaintext);
        isShowing = false;
        // Undo is for what the user typed. It would empty the entry, or take
        // back another device's edit.
        quill.history.clear();
      },
      onStateChange(state) {
        setEntryState(state);
        updateEditing({ isEditable: state === "editable" });
        // Unless the user is in a dialog or the search box by now.
        const hasFocus = document.activeElement !== document.body;
        if (quill.isEnabled() && !hasFocus) quill.focus();
      },
      isComposing: () => quill.composition.isComposing,
    });
    entryRef.current = entry;
    setEntryId(entry.id);

    const onTextChange = () => {
      if (!isShowing) entry.edited();
    };
    quill.on("text-change", onTextChange);
    // Quill counts it as over only after it has emitted this.
    const onCompositionEnd = () => queueMicrotask(entry.refresh);
    quill.on("composition-end", onCompositionEnd);

    return () => {
      quill.off("composition-end", onCompositionEnd);
      quill.off("text-change", onTextChange);
      entry.close();
    };
  }, [router]);

  useEffect(() => {
    // Otherwise a new entry would lose the focus.
    if (editingRef.current.isReadOnly !== isReadOnly) {
      updateEditing({ isReadOnly });
    }
  }, [isReadOnly]);

  // The entry may have changed on another device or in another tab.
  useEffect(() => {
    entryRef.current?.refresh();
  }, [cache]);

  async function changeStatus(change: (id: string) => Promise<void>) {
    if (!journal) return;
    setStatusFailed(false);
    try {
      await change(journal.id);
    } catch (error) {
      console.error("Unable to change the status", (error as Error)?.name);
      setStatusFailed(true);
    }
  }

  return (
    <>
      <Tooltip id="tooltip" className="entry-tooltip" />
      {entryState === "undecryptable" && (
        <div className="column mb-3">
          <p
            data-test="editor-decryption-error"
            className="rounded-page bg-paper-shade p-4 text-sm text-error"
          >
            This entry couldn&apos;t be decrypted with your current password, so
            it can&apos;t be shown or edited. It may have been encrypted with an
            earlier password.
          </p>
        </div>
      )}
      {(entryState === "deleted" || statusFailed) && (
        <div className="column mb-3">
          <p
            role="alert"
            className="rounded-page bg-paper-shade p-4 text-sm text-error"
          >
            {entryState === "deleted"
              ? "This entry was permanently deleted, so it can't be edited any more."
              : "This entry couldn't be moved. Please try again."}
          </p>
        </div>
      )}
      {/* Quill adds its toolbar next to the editor. */}
      <div className="entry">
        <div
          id="editor"
          ref={editorRef}
          data-test="editor"
          className="min-h-[60vh]"
        />
      </div>
      {/* The space at the bottom is for the new-entry button. */}
      <div className="column flex flex-col gap-2.5 pb-24 pt-2">
        {journal && (
          // Its button follows the date, because the new-entry button can cover
          // the right-hand end of the row.
          <div className="flex items-center gap-2 text-ink-muted">
            <div
              className="inline-flex w-fit items-center gap-2"
              data-tooltip-id="tooltip"
              data-tooltip-html={`Created: ${dayjs(journal.createdAt).format(
                "MMM D h:mm A",
              )}<br/>Updated: ${dayjs(journal.updatedAt).format("MMM D h:mm A")}`}
              data-tooltip-place="bottom"
              data-tooltip-variant="info"
            >
              <CalendarIcon className="w-[18px] flex-none" aria-hidden="true" />
              <p className="text-sm tabular-nums">
                {dayjs(journal.updatedAt).format("MMM D h:mm A")}
              </p>
            </div>
            {journal.status === "TRASHED" ? (
              <button
                className="grid h-11 w-11 place-items-center rounded-md hover:text-ink"
                data-tooltip-id="tooltip"
                data-tooltip-html="Remove from Trash"
                data-tooltip-place="bottom"
                data-tooltip-variant="info"
                onClick={() => changeStatus(restoreEntry)}
              >
                <ArchiveBoxIcon className="w-5" />
              </button>
            ) : (
              <button
                className="grid h-11 w-11 place-items-center rounded-md hover:text-ink"
                data-tooltip-id="tooltip"
                data-tooltip-html="Send to Trash"
                data-tooltip-place="bottom"
                data-tooltip-variant="info"
                onClick={() => changeStatus(trashEntry)}
              >
                <ArchiveBoxXMarkIcon className="w-5" />
              </button>
            )}
          </div>
        )}

        {entryState !== "undecryptable" && (
          // A new key for each page, so a question never outlives its entry.
          <FollowUpQuestion
            key={router.asPath}
            prompt={prompt}
            editorRef={editorRef}
            getConversation={() =>
              parseConversation(quillRef.current.getContents().ops)
            }
            onQuestion={(question) =>
              appendQuestion(quillRef.current, question)
            }
          />
        )}

        <OtherEntries {...{ journal, prompt }} />
      </div>
    </>
  );
}

// Return before or after the model's quote starts a plain line. By default the
// new line would also be marked as written by the model.
const leaveModelQuote = {
  key: "Enter",
  format: ["author"],
  handler(this: { quill: Quill }, range, context) {
    const isAtLineStart = context.offset === 0;
    const isAtLineEnd = context.suffix === "";
    const isInside = !isAtLineStart && !isAtLineEnd;
    if (range.length > 0 || isInside) return true; // Quill's default
    const plain = { blockquote: false, author: false };
    // The line break ends the line above it, so at the start of the quote that
    // is the new line, and elsewhere it's the quote.
    this.quill.insertText(
      range.index,
      "\n",
      isAtLineStart ? plain : modelQuote,
      "user",
    );
    if (!isAtLineStart) {
      this.quill.formatLine(range.index + 1, 1, plain, "user");
    }
    this.quill.setSelection(range.index + 1, 0, "user");
    return false;
  },
};

// Adds the question to the end of the entry as a blockquote, and puts the
// cursor on a new line below it for the answer.
function appendQuestion(quill: Quill, question: string) {
  const end = quill.getLength() - 1; // before the entry's final line break
  const [lastLine] = quill.getLine(end);
  const lastLineFormats = lastLine?.formats() ?? {};
  const lastLineIsEmpty = !lastLine || lastLine.length() === 1;

  const separator = lastLineIsEmpty
    ? []
    : [{ insert: "\n", attributes: lastLineFormats }, { insert: "\n" }];
  const plainLine = Object.fromEntries(
    Object.keys(lastLineFormats).map((format) => [format, null]),
  );

  // As if the user had typed it, so that it's saved and can be undone.
  quill.updateContents(
    [
      { retain: end },
      ...separator,
      { insert: question },
      { insert: "\n", attributes: modelQuote },
      { retain: 1, attributes: plainLine },
    ] as any,
    "user",
  );
  quill.setSelection(quill.getLength() - 1, 0, "user");
}

/**
 * Shows an entry's text. If there is an earlier version in the editor, only
 * what differs is changed, which keeps the cursor where it was in the text.
 */
function showContents(quill: Quill, plaintext: string) {
  try {
    const contents = new Delta(JSON.parse(plaintext));
    quill.updateContents(quill.getContents().diff(contents));
  } catch (err) {
    quill.setText(plaintext);
  }
}
