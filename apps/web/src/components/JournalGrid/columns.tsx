import Link from "next/link";
import { clsx } from "clsx";
import { createColumnHelper } from "@tanstack/react-table";
import { TrashIcon } from "@heroicons/react/24/outline";

import dayjs from "src/lib/dayjs";
import { UndecryptableLabel } from "src/components/UndecryptableLabel";
import type { CachedJournal } from "src/services/journal";
import { useAppDispatch } from "src/store";
import { setModal } from "src/store/modal";
import { features } from "./features";

const helper = createColumnHelper<typeof features, CachedJournal>();

export const columns = helper.columns([
  helper.display({
    id: "entry",
    header: "Entry",
    cell: ({ row }) => <EntryLink journal={row.original} />,
  }),
  // The cache holds dates as either strings or Date objects.
  helper.accessor((journal) => new Date(journal.createdAt), {
    id: "created",
    header: "Created",
    sortFn: "datetime",
    sortDescFirst: true,
    cell: ({ getValue }) => <Timestamp date={getValue()} />,
    meta: { className: "hidden w-40 sm:table-cell" },
  }),
  helper.accessor((journal) => new Date(journal.updatedAt), {
    id: "updated",
    header: "Updated",
    sortFn: "datetime",
    sortDescFirst: true,
    cell: ({ getValue }) => <Timestamp date={getValue()} />,
    meta: { className: "w-28 sm:w-40" },
  }),
]);

// The Trash page is the only place where an entry can be deleted for good.
export const trashColumns = helper.columns([
  ...columns,
  helper.display({
    id: "delete",
    header: () => <span className="sr-only">Delete</span>,
    cell: ({ row }) => <DeleteButton journal={row.original} />,
    meta: { className: "w-14 md:w-20" },
  }),
]);

function EntryLink({ journal }: { journal: CachedJournal }) {
  return (
    <Link
      href={`/journal/${journal.id}`}
      data-test="JournalList-entry"
      className="flex h-[68px] flex-col justify-center pl-[18px] pr-4 -outline-offset-2 md:pl-10"
    >
      {journal.prompt && (
        <span className="block truncate font-print text-xl leading-[26px]">
          {journal.prompt.text}
        </span>
      )}
      {journal.decryptionFailed ? (
        <UndecryptableLabel />
      ) : (
        <span
          className={clsx(
            "block truncate font-write leading-6",
            journal.prompt ? "text-[15px] text-ink-muted" : "text-base",
          )}
        >
          {journal.plaintext?.trim() || "Empty entry"}
        </span>
      )}
    </Link>
  );
}

function DeleteButton({ journal }: { journal: CachedJournal }) {
  const dispatch = useAppDispatch();
  return (
    <button
      type="button"
      title="Permanently Delete"
      aria-label="Permanently Delete"
      className="grid h-11 w-11 place-items-center rounded-md text-ink-muted hover:text-ink"
      onClick={() => {
        dispatch(
          setModal({
            name: "DeleteEntryModal",
            isVisible: true,
            keepOpen: false,
            journalId: journal.id,
          }),
        );
      }}
    >
      <TrashIcon className="w-5" aria-hidden="true" />
    </button>
  );
}

function Timestamp({ date }: { date: Date }) {
  return (
    <time
      dateTime={date.toISOString()}
      className="block whitespace-nowrap text-[13px] tabular-nums text-ink-muted sm:text-sm"
    >
      {dayjs(date).format("MMM D h:mm A")}
    </time>
  );
}
