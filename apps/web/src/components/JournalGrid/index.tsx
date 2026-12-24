import { useEffect } from "react";
import { batch } from "@tanstack/react-store";
import { useTable } from "@tanstack/react-table";
import type { SortDirection } from "@tanstack/react-table";
import { ChevronDownIcon, ChevronUpIcon } from "@heroicons/react/20/solid";
import { clsx } from "clsx";

import type { CachedJournal } from "src/services/journal";
import { columns } from "./columns";
import { features } from "./features";
import { useUrlAtoms } from "./urlState";

interface JournalGridProps {
  caption: string;
  emptyMessage: string;
  // Has to be the same array until the entries change.
  journals: CachedJournal[];
}

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

const PAGE_BUTTON_CLASSES =
  "rounded-md border border-gray-300 bg-white px-3 py-1.5 font-medium hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50";

const getRowId = (journal: CachedJournal) => journal.id;

export function JournalGrid({
  caption,
  emptyMessage,
  journals,
}: JournalGridProps) {
  const atoms = useUrlAtoms();
  const table = useTable(
    {
      features,
      columns,
      data: journals,
      getRowId,
      atoms,
      enableMultiSort: false,
      enableSortingRemoval: false,
      // Every sync passes new data, which would go back to the first page.
      autoResetPageIndex: false,
    },
    // The state this component renders again for.
    ({ sorting, pagination }) => ({ sorting, pagination }),
  );
  const { pageIndex, pageSize } = table.state.pagination;
  const rowCount = table.getRowCount();
  const pageCount = table.getPageCount();

  // The page can be past the end, after deletions or with an old link.
  const isPastEnd = pageCount > 0 && pageIndex >= pageCount;
  useEffect(() => {
    if (isPastEnd) table.lastPage();
  }, [isPastEnd]);

  if (rowCount === 0) {
    return (
      <p className="p-6 text-center text-sm text-gray-500">{emptyMessage}</p>
    );
  }

  const firstRow = pageIndex * pageSize + 1;
  const lastRow = Math.min(firstRow + pageSize - 1, rowCount);

  return (
    // Leaves room for the button in the bottom right corner.
    <div className="pb-20">
      <table className="w-full table-fixed bg-white text-left text-sm shadow">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-gray-200 bg-gray-50">
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => {
                const { column } = header;
                const sorted = column.getIsSorted();
                return (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={sorted ? ARIA_SORT[sorted] : undefined}
                    className={clsx(
                      "font-semibold text-gray-700",
                      column.columnDef.meta?.className,
                    )}
                  >
                    {column.getCanSort() ? (
                      <button
                        type="button"
                        className="flex w-full items-center gap-x-1 px-4 py-3 hover:text-gray-900"
                        onClick={() => {
                          batch(() => {
                            column.toggleSorting();
                            table.firstPage();
                          });
                        }}
                      >
                        <table.FlexRender header={header} />
                        {sorted && <SortIcon direction={sorted} />}
                      </button>
                    ) : (
                      <span className="block px-4 py-3 sm:px-6">
                        <table.FlexRender header={header} />
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody className="divide-y divide-gray-200">
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id} className="hover:bg-gray-50">
              {row.getAllCells().map((cell) => (
                <td
                  key={cell.id}
                  className={cell.column.columnDef.meta?.className}
                >
                  <table.FlexRender cell={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {pageCount > 1 && (
        <nav
          aria-label="Pages"
          className="flex items-center gap-x-3 px-4 py-4 text-sm text-gray-700 sm:px-6"
        >
          <button
            type="button"
            className={PAGE_BUTTON_CLASSES}
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
          >
            Previous
          </button>
          <button
            type="button"
            className={PAGE_BUTTON_CLASSES}
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
          >
            Next
          </button>
          <p role="status">
            {firstRow}–{lastRow} of {rowCount}
          </p>
        </nav>
      )}
    </div>
  );
}

function SortIcon({ direction }: { direction: SortDirection }) {
  const Icon = direction === "desc" ? ChevronDownIcon : ChevronUpIcon;
  return <Icon className="h-4 w-4" aria-hidden="true" />;
}
