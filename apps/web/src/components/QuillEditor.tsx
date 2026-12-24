import { useEffect, useRef, useState } from "react";
import Quill from "quill";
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
import { createAutosave } from "src/services/autosave";
import type { Autosave } from "src/services/autosave";
import { encrypt, decrypt } from "src/services/crypto";
import dayjs from "src/lib/dayjs";
import { trpc } from "src/services/trpc";

import { setNetworkStatus, NetworkStatus } from "src/store/network";
import { JournalStatus } from "@prisma/client";

import { OtherEntries } from "./OtherEntries";

export default function QuillEditor(props) {
  const queryClient = useQueryClient();
  const { user, prompt, router, loading, dispatch, modal } = props;
  const [journal, setJournal] = useState(props.journal);
  const [undecryptable, setUndecryptable] = useState(false);

  const quillRef: any = useRef(null);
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
              "MMM D h:mm A"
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
                  deleteEntry(journal, autosaveRef.current, router, dispatch);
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

      <OtherEntries {...{ journal, prompt }} />
    </>
  );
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
