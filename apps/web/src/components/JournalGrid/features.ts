import {
  createPaginatedRowModel,
  createSortedRowModel,
  metaHelper,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_datetime,
  tableFeatures,
} from "@tanstack/react-table";

type JournalColumnMeta = {
  // Applied to the column's header and to each of its cells.
  className?: string;
};

// Everything the grid can do. It lives outside the component because the table
// needs the same object on every render. Leave out what the grid doesn't use:
// each feature adds state and code to the bundle.
export const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { datetime: sortFn_datetime },
  rowPaginationFeature,
  paginatedRowModel: createPaginatedRowModel(),
  columnMeta: metaHelper<JournalColumnMeta>(),
});
