import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { journalIndex } from "src/services/journal";

export function SearchBar({ search, setSearch, setSearchResults, user }) {
  const searchIndex = (e) => {
    setSearch(e.target.value);
    if (e.target.value.length > 0) {
      const results = journalIndex.search(e.target.value);
      setSearchResults(results);
    } else {
      setSearchResults([]);
    }
  };

  return (
    <>
      <form
        className="flex min-w-0 flex-1"
        // Submitting it would put the search, which can be text from an entry,
        // in the URL and send it to the server.
        onSubmit={(e) => e.preventDefault()}
      >
        <label htmlFor="search-field" className="sr-only">
          Search
        </label>
        <div className="flex min-w-0 flex-1 items-center gap-2.5 focus-within:shadow-[0_1px_0_currentColor]">
          <MagnifyingGlassIcon
            className="h-5 w-5 flex-none"
            aria-hidden="true"
          />
          <input
            id="search-field"
            onChange={searchIndex}
            className="h-11 min-w-0 flex-1 border-0 bg-transparent p-0 text-base text-cover-ink outline-none placeholder:text-cover-muted focus:ring-0 md:text-ink md:placeholder:text-ink-muted"
            placeholder="Search"
            type="search"
            // The browser would keep what is typed, for its suggestions.
            autoComplete="off"
            value={search}
          />
        </div>
      </form>
    </>
  );
}
