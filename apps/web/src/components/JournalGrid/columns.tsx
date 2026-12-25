import Link from "next/link";
import { createColumnHelper } from "@tanstack/react-table";

import dayjs from "src/lib/dayjs";
import type { CachedJournal } from "src/services/journal";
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
    meta: { className: "hidden w-44 sm:table-cell" },
  }),
  helper.accessor((journal) => new Date(journal.updatedAt), {
    id: "updated",
    header: "Updated",
    sortFn: "datetime",
    sortDescFirst: true,
    cell: ({ getValue }) => <Timestamp date={getValue()} />,
    meta: { className: "w-36 sm:w-44" },
  }),
]);

function EntryLink({ journal }: { journal: CachedJournal }) {
  return (
    <Link
      href={`/journal/${journal.id}`}
      data-test="JournalList-entry"
      className="block px-4 py-4 font-medium sm:px-6"
    >
      {journal.prompt && (
        <span className="block truncate text-indigo-600">
          {journal.prompt.text}
        </span>
      )}
      {journal.decryptionFailed ? (
        <span className="block truncate italic text-red-500">
          Unable to decrypt this entry
        </span>
      ) : (
        <span className="block truncate text-gray-600">
          {journal.plaintext?.trim() || "Empty entry"}
        </span>
      )}
    </Link>
  );
}

function Timestamp({ date }: { date: Date }) {
  return (
    <time
      dateTime={date.toISOString()}
      className="block whitespace-nowrap px-4 py-4 text-gray-500"
    >
      {dayjs(date).format("MMM D h:mm A")}
    </time>
  );
}
