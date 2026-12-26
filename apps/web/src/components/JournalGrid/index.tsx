import { useEffect } from "react";
import { batch } from "@tanstack/react-store";
import { useTable } from "@tanstack/react-table";
import type { ColumnDef, SortDirection } from "@tanstack/react-table";
import { ChevronDownIcon, ChevronUpIcon } from "@heroicons/react/20/solid";
import { clsx } from "clsx";

import type { CachedJournal } from "src/services/journal";
import { columns as defaultColumns } from "./columns";
import { features } from "./features";
import { useUrlAtoms } from "./urlState";

interface JournalGridProps {
  caption: string;
  emptyMessage: string;
  // Has to be the same array until the entries change.
  journals: CachedJournal[];
  // Has to be the same array on every render.
  columns?: ColumnDef<typeof features, CachedJournal, any>[];
}

const ARIA_SORT = { asc: "ascending", desc: "descending" } as const;

const getRowId = (journal: CachedJournal) => journal.id;

export function JournalGrid({
  caption,
  emptyMessage,
  journals,
  columns = defaultColumns,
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
      <p className="px-[18px] py-8 text-[15px] text-ink-muted md:px-10">
        {emptyMessage}
      </p>
    );
  }

  const firstRow = pageIndex * pageSize + 1;
  const lastRow = Math.min(firstRow + pageSize - 1, rowCount);

  return (
    // Leaves room for the button in the bottom right corner.
    <div className="pb-24 md:pt-[18px]">
      <table className="w-full table-fixed text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-ink-muted text-[13px]">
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
                      "p-0 font-semibold",
                      sorted ? "text-ink" : "text-ink-muted",
                      column.columnDef.meta?.className,
                    )}
                  >
                    {column.getCanSort() ? (
                      <button
                        type="button"
                        className="flex h-11 w-full items-center gap-x-1 hover:text-ink"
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
                      <span className="block pl-[18px] md:pl-10">
                        <table.FlexRender header={header} />
                      </span>
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody className="divide-y border-b">
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id} className="hover:bg-paper-shade">
              {row.getAllCells().map((cell) => (
                <td
                  key={cell.id}
                  className={clsx("p-0", cell.column.columnDef.meta?.className)}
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
          className="flex items-center gap-x-2.5 px-[18px] py-[18px] text-sm text-ink-muted md:px-10"
        >
          <button
            type="button"
            className="btn-secondary"
            disabled={!table.getCanPreviousPage()}
            onClick={() => table.previousPage()}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn-secondary"
            disabled={!table.getCanNextPage()}
            onClick={() => table.nextPage()}
          >
            Next
          </button>
          <p role="status" className="ml-1.5 tabular-nums">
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
