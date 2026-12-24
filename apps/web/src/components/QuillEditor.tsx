import { useEffect, useRef, useState } from "react";
import Quill, { Parchment } from "quill";
import QuillMarkdown from "quilljs-markdown";
import { useQueryClient } from "react-query";
import { CalendarIcon } from "@heroicons/react/20/solid";
import {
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
    const changeHandler = () =>
      autosave(quillRef, journal, prompt, setJournal, dispatch);
    quillRef.current.on("text-change", changeHandler);

    return () => {
      clearTimeout(quillRef.current.__timeout);
      quillRef.current.off("text-change", changeHandler);
    };
  }, [user, router, journal, prompt, modal]);

  useEffect(() => {
    quillRef.current.__undecryptable = false;
    quillRef.current.enable();
    setUndecryptable(false);
    quillRef.current.setText("");
    setJournal(props.journal);
    loadSavedData(quillRef, props.journal, setUndecryptable);
  }, [router]);

  useEffect(() => {
    queryClient.prefetchQuery({ queryKey: "journal", staleTime: 1000 });
  }, [journal]);

  return (
    <>
      <Tooltip id="tooltip" />
      {undecryptable && (
        <p
          data-test="editor-decryption-error"
          className="mb-3 rounded-md bg-red-50 p-3 text-sm text-red-700"
        >
          This entry couldn&apos;t be decrypted with your current password, so
          it can&apos;t be shown or edited. It may have been encrypted with an
          earlier password.
        </p>
      )}
      <div
        id="editor"
        ref={editorRef}
        data-test="editor"
        style={{ fontSize: "15px" }}
        className="min-h-[60vh]"
      />
      {journal && (
        <div className="flex mt-3 justify-between">
          <div
            className="inline-flex items-center w-fit"
            data-tooltip-id="tooltip"
            data-tooltip-html={`Created: ${dayjs(journal.createdAt).format(
              "MMM D h:mm A",
            )}<br/>Updated: ${dayjs(journal.updatedAt).format("MMM D h:mm A")}`}
            data-tooltip-place="bottom"
            data-tooltip-variant="info"
          >
            <CalendarIcon
              className="mr-1.5 w-5 flex-shrink-0 text-gray-400 inline"
              aria-hidden="true"
            />
            <p className="text-sm inline text-gray-500">
              {dayjs(journal.updatedAt).format("MMM D h:mm A")}
            </p>
          </div>
          {journal.status === JournalStatus.TRASHED ? (
            <div className="flex justify-end">
              <button
                className="inline-flex items-center mr-1"
                data-tooltip-id="tooltip"
                data-tooltip-html="Permanently Delete"
                data-tooltip-place="bottom"
                data-tooltip-variant="info"
                onClick={() => {
                  deleteEntry(journal, router, dispatch);
                }}
              >
                <TrashIcon className="w-5 stroke-gray-500" />
              </button>
              <button
                className="inline-flex items-center"
                data-tooltip-id="tooltip"
                data-tooltip-html="Remove from Trash"
                data-tooltip-place="bottom"
                data-tooltip-variant="info"
                onClick={(e) => {
                  removeFromTrash(journal, setJournal, dispatch);
                }}
              >
                <ArchiveBoxIcon className="w-5 stroke-gray-500" />
              </button>
            </div>
          ) : (
            <button
              className="inline-flex items-center"
              data-tooltip-id="tooltip"
              data-tooltip-html="Send to Trash"
              data-tooltip-place="bottom"
              data-tooltip-variant="info"
              onClick={(e) => {
                sendToTrash(journal, setJournal, dispatch);
              }}
            >
              <ArchiveBoxXMarkIcon className="w-5 stroke-gray-500" />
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
          getEntryText={() => quillRef.current.getText()}
          getConversation={() =>
            parseConversation(quillRef.current.getContents().ops)
          }
          onQuestion={(question) => appendQuestion(quillRef.current, question)}
        />
      )}

      <OtherEntries {...{ journal, prompt }} />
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

async function autosave(quillRef, journal, prompt, setJournal, dispatch) {
  clearTimeout(quillRef.current.__timeout);
  // Never overwrite a journal we couldn't decrypt: its ciphertext is the
  // only copy of the entry.
  if (quillRef.current.__undecryptable) return;
  quillRef.current.__timeout = setTimeout(async function () {
    const { ciphertext, iv } = await encrypt(
      JSON.stringify(quillRef.current.getContents()),
    );

    dispatch(setNetworkStatus(NetworkStatus.pending));
    if (journal?.id) {
      await trpc.journal.updateJournal
        .mutate({
          id: journal.id,
          ciphertext: Buffer.from(ciphertext) as any,
          iv: Buffer.from(iv) as any,
        })
        .then(() => {
          setJournal({ ...journal, updatedAt: new Date() });
        })
        .catch((err) => {
          console.error(err);
          dispatch(setNetworkStatus(NetworkStatus.failed));
        });
    } else {
      await trpc.journal.createJournal
        .mutate({
          promptId: prompt ? String(prompt.id) : undefined,
          ciphertext: Buffer.from(ciphertext) as any,
          iv: Buffer.from(iv) as any,
        })
        .then(({ id }) => {
          const now = new Date();
          setJournal({ id, createdAt: now, updatedAt: now });
        })
        .catch((err) => {
          console.error(err);
          dispatch(setNetworkStatus(NetworkStatus.failed));
        });
    }
    dispatch(setNetworkStatus(NetworkStatus.succeeded));
  }, 1000);
}

async function loadSavedData(quillRef, journal, setUndecryptable) {
  if (journal?.id) {
    let decrypted: string;
    try {
      decrypted = await decrypt(journal.ciphertext, journal.iv);
    } catch (err) {
      console.error(`Unable to decrypt journal ${journal.id}`, err);
      quillRef.current.__undecryptable = true;
      quillRef.current.disable();
      clearTimeout(quillRef.current.__timeout);
      setUndecryptable(true);
      return;
    }
    try {
      quillRef.current.setContents(JSON.parse(decrypted));
    } catch (err) {
      quillRef.current.setText(decrypted);
    }

    clearTimeout(quillRef.current.__timeout);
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
async function deleteEntry(journal, router, dispatch) {
  dispatch(setNetworkStatus(NetworkStatus.pending));
  await trpc.journal.updateJournalStatus.mutate({
    id: journal.id,
    status: JournalStatus.DELETED,
  });
  dispatch(setNetworkStatus(NetworkStatus.succeeded));
  router.push("/journal");
}
