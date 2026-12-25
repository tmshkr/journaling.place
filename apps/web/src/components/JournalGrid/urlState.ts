import { useEffect, useState } from "react";
import Router, { useRouter } from "next/router";
import { batch, createAtom } from "@tanstack/react-store";
import type { PaginationState, SortingState } from "@tanstack/react-table";

const PAGE_SIZE = 25;
const SORTABLE_COLUMNS = ["created", "updated"];
const DEFAULT_SORT = "-updated";

type Query = Record<string, string | string[] | undefined>;

// `?sort=-created&page=2` means newest created first, second page. Anything
// else in the URL falls back to the defaults, which are left out of it.
function parseSorting({ sort }: Query): SortingState {
  const value = typeof sort === "string" ? sort : DEFAULT_SORT;
  const desc = value.startsWith("-");
  const id = desc ? value.slice(1) : value;
  return SORTABLE_COLUMNS.includes(id)
    ? [{ id, desc }]
    : parseSorting({ sort: DEFAULT_SORT });
}

function parsePagination({ page }: Query): PaginationState {
  const isPage = typeof page === "string" && /^[1-9]\d{0,5}$/.test(page);
  return { pageIndex: isPage ? Number(page) - 1 : 0, pageSize: PAGE_SIZE };
}

function toSearch(sorting: SortingState, { pageIndex }: PaginationState) {
  const params = new URLSearchParams();
  const sort = sorting.map(({ id, desc }) => (desc ? `-${id}` : id)).join();
  if (sort && sort !== DEFAULT_SORT) params.set("sort", sort);
  if (pageIndex > 0) params.set("page", String(pageIndex + 1));
  return params.toString();
}

function searchOf(query: Query) {
  return toSearch(parseSorting(query), parsePagination(query));
}

function createUrlAtoms(query: Query) {
  const sorting = createAtom<SortingState>(parseSorting(query));
  const pagination = createAtom<PaginationState>(parsePagination(query));
  const search = createAtom(() => toSearch(sorting.get(), pagination.get()));
  return { atoms: { sorting, pagination }, search };
}

// Keeps the sort order and page in the URL, so that a reload, or going back
// from an entry, returns to the same place. The app owns these two slices for
// that reason, as atoms that the table reads and writes directly.
//
// The URL never holds anything from an entry: it reaches the server and the
// browser history, and entries are end-to-end encrypted.
export function useUrlAtoms() {
  const { query } = useRouter();
  const [{ atoms, search }] = useState(() => createUrlAtoms(query));

  useEffect(() => {
    const subscription = search.subscribe((next) => {
      if (next === searchOf(Router.query)) return;
      // Also scrolls to the top, where the new page starts.
      Router.replace({ pathname: Router.pathname, search: next }, undefined, {
        shallow: true,
      });
    });
    return () => subscription.unsubscribe();
  }, [search]);

  // The URL can also change by itself, such as by a click on the sidebar link.
  useEffect(() => {
    if (searchOf(query) === search.get()) return;
    batch(() => {
      atoms.sorting.set(parseSorting(query));
      atoms.pagination.set(parsePagination(query));
    });
  }, [query, atoms, search]);

  return atoms;
}
