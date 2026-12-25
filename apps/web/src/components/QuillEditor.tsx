import { useEffect, useRef, useState } from "react";
import Quill, { Parchment } from "quill";
import QuillMarkdown from "quilljs-markdown";
import { useQueryClient } from "react-query";
import {
  CalendarIcon,
  TrashIcon,
  ArchiveBoxIcon,
  ArchiveBoxXMarkIcon,
} from "@heroicons/react/24/outline";
import { Tooltip } from "react-tooltip";
import "react-tooltip/dist/react-tooltip.css";
import "quilljs-markdown/dist/quilljs-markdown-common-style.css";
import "quill/dist/quill.core.css";
import "quill/dist/quill.snow.css";

import { setLoading } from "src/store/loading";
import { createAutosave } from "src/services/autosave";
import type { Autosave } from "src/services/autosave";
import { encrypt, decrypt } from "src/services/crypto";
import dayjs from "src/lib/dayjs";
import { trpc } from "src/services/trpc";

import { setNetworkStatus, NetworkStatus } from "src/store/network";
import { JournalStatus } from "@prisma/client";

import { OtherEntries } from "./OtherEntries";
import { FollowUpQuestion } from "./FollowUpQuestion";
import { modelQuote, parseConversation } from "src/services/entryConversation";

// Lets a line keep who wrote it, as <blockquote data-author="model">.
Quill.register(
  new Parchment.Attributor("author", "data-author", {
    scope: Parchment.Scope.BLOCK,
    whitelist: [modelQuote.author],
  }),
);

export default function QuillEditor(props) {
  const queryClient = useQueryClient();
  const { user, prompt, router, loading, dispatch, modal } = props;
  const [journal, setJournal] = useState(props.journal);
  const [undecryptable, setUndecryptable] = useState(false);

  const quillRef: any = useRef(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const autosaveRef = useRef<Autosave | null>(null);
  const promptRef = useRef(prompt);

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
  }, [user, router, journal, prompt, modal]);

  // Updated in an effect, not while rendering, so that the last save of an
  // entry still sees that entry's prompt.
  useEffect(() => {
    promptRef.current = prompt;
  }, [prompt]);

  // Opens the page's entry. Its saves belong to it, even if they finish after
  // the user has moved on to another one.
  useEffect(() => {
    const quill: Quill = quillRef.current;
    let isOpen = true;
    let journalId: string | undefined = props.journal?.id;

    const autosave = createAutosave({
      read: () => ({
        contents: JSON.stringify(quill.getContents()),
        promptId: promptRef.current?.id,
      }),
      save: async ({ contents, promptId }) => {
        dispatch(setNetworkStatus(NetworkStatus.pending));
        try {
          if (journalId) {
            await updateEntry(journalId, contents);
          } else {
            journalId = await createEntry(contents, promptId);
          }
        } catch (err) {
          console.error(err);
          dispatch(setNetworkStatus(NetworkStatus.failed));
          return;
        }
        dispatch(setNetworkStatus(NetworkStatus.succeeded));

        if (isOpen) {
          const now = new Date();
          setJournal((current) => ({
            createdAt: now,
            ...current,
            id: journalId,
            updatedAt: now,
          }));
        } else {
          // The next page may have loaded the entries before this save.
          queryClient.invalidateQueries("journal", undefined, {
            cancelRefetch: true,
          });
        }
      },
    });
    autosaveRef.current = autosave;

    quill.enable();
    setUndecryptable(false);
    quill.setText("");
    setJournal(props.journal);

    // Autosave starts once the entry is loaded, and never for one we couldn't
    // decrypt: its ciphertext is the only copy of the entry.
    if (props.journal?.id) {
      decrypt(props.journal.ciphertext, props.journal.iv).then(
        (decrypted) => {
          if (!isOpen) return;
          showContents(quill, decrypted);
          quill.on("text-change", autosave.schedule);
        },
        (err) => {
          if (!isOpen) return;
          console.error(`Unable to decrypt journal ${props.journal.id}`, err);
          quill.disable();
          setUndecryptable(true);
        },
      );
    } else {
      quill.on("text-change", autosave.schedule);
    }

    return () => {
      isOpen = false;
      quill.off("text-change", autosave.schedule);
      autosave.saveNow();
    };
  }, [router]);

  useEffect(() => {
    queryClient.prefetchQuery({ queryKey: "journal", staleTime: 1000 });
  }, [journal]);

  return (
    <>
      <Tooltip id="tooltip" className="entry-tooltip" />
      {undecryptable && (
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
          // Its buttons follow the date, because the new-entry button can cover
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
            {journal.status === JournalStatus.TRASHED ? (
              <div className="flex">
                {/* First, where "Send to Trash" was, so that a double-click there
                    can't delete the entry for good. */}
                <button
                  className="grid h-11 w-11 place-items-center rounded-md hover:text-ink"
                  data-tooltip-id="tooltip"
                  data-tooltip-html="Remove from Trash"
                  data-tooltip-place="bottom"
                  data-tooltip-variant="info"
                  onClick={(e) => {
                    removeFromTrash(journal, setJournal, dispatch);
                  }}
                >
                  <ArchiveBoxIcon className="w-5" />
                </button>
                <button
                  className="grid h-11 w-11 place-items-center rounded-md hover:text-ink"
                  data-tooltip-id="tooltip"
                  data-tooltip-html="Permanently Delete"
                  data-tooltip-place="bottom"
                  data-tooltip-variant="info"
                  onClick={() => {
                    deleteEntry(journal, autosaveRef.current, router, dispatch);
                  }}
                >
                  <TrashIcon className="w-5" />
                </button>
              </div>
            ) : (
              <button
                className="grid h-11 w-11 place-items-center rounded-md hover:text-ink"
                data-tooltip-id="tooltip"
                data-tooltip-html="Send to Trash"
                data-tooltip-place="bottom"
                data-tooltip-variant="info"
                onClick={(e) => {
                  sendToTrash(journal, setJournal, dispatch);
                }}
              >
                <ArchiveBoxXMarkIcon className="w-5" />
              </button>
            )}
          </div>
        )}

        {!undecryptable && (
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

async function createEntry(contents: string, promptId?: string) {
  const { ciphertext, iv } = await encrypt(contents);
  const { id } = await trpc.journal.createJournal.mutate({
    promptId: promptId ? String(promptId) : undefined,
    ciphertext: Buffer.from(ciphertext) as any,
    iv: Buffer.from(iv) as any,
  });
  return id;
}

async function updateEntry(id: string, contents: string) {
  const { ciphertext, iv } = await encrypt(contents);
  await trpc.journal.updateJournal.mutate({
    id,
    ciphertext: Buffer.from(ciphertext) as any,
    iv: Buffer.from(iv) as any,
  });
}

function showContents(quill: Quill, decrypted: string) {
  try {
    quill.setContents(JSON.parse(decrypted));
  } catch (err) {
    quill.setText(decrypted);
  }
}

async function sendToTrash(journal, setJournal, dispatch) {
  dispatch(setNetworkStatus(NetworkStatus.pending));
  await trpc.journal.updateJournalStatus.mutate({
    id: journal.id,
    status: JournalStatus.TRASHED,
  });
  dispatch(setNetworkStatus(NetworkStatus.succeeded));
  setJournal({
    ...journal,
    updatedAt: new Date(),
    status: JournalStatus.TRASHED,
  });
}
async function removeFromTrash(journal, setJournal, dispatch) {
  dispatch(setNetworkStatus(NetworkStatus.pending));
  await trpc.journal.updateJournalStatus.mutate({
    id: journal.id,
    status: JournalStatus.ACTIVE,
  });
  dispatch(setNetworkStatus(NetworkStatus.succeeded));
  setJournal({
    ...journal,
    updatedAt: new Date(),
    status: JournalStatus.ACTIVE,
  });
}
async function deleteEntry(journal, autosave, router, dispatch) {
  // A later save would put the deleted text back.
  await autosave.cancel();
  dispatch(setNetworkStatus(NetworkStatus.pending));
  await trpc.journal.updateJournalStatus.mutate({
    id: journal.id,
    status: JournalStatus.DELETED,
  });
  dispatch(setNetworkStatus(NetworkStatus.succeeded));
  router.push("/journal");
}
