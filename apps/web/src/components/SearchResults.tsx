import Link from "next/link";
import { useQueryClient } from "react-query";
import { highlight } from "src/utils/highlight";

export function SearchResults({
  search,
  setSearch,
  searchResults,
  setSearchResults,
}) {
  const queryClient = useQueryClient();
  if (searchResults.length === 0) {
    return null;
  }
  const cache: any = queryClient.getQueryData("journal");

  if (!cache) {
    return null;
  }

  return (
    <div
      data-test="search-results"
      className="sheet absolute left-0 right-1.5 top-full max-h-[75vh] overflow-y-auto md:left-6 md:right-6"
    >
      {searchResults.map((key, index) => {
        const entry = cache.journalsById[key];
        // Deleted, perhaps on another device, since the search.
        if (!entry) return null;
        return (
          <Link
            key={`${key}#${index}`}
            href={`/journal/${entry.id}`}
            onClick={() => {
              setSearch("");
              setSearchResults([]);
            }}
            className="block border-b px-5 py-3.5 last:border-b-0 hover:bg-paper-shade"
          >
            {entry.prompt && (
              <h3 className="font-print text-xl leading-6">
                <Highlighted text={entry.prompt.text} search={search} />
              </h3>
            )}
            <p className="truncate font-write text-[15px] leading-[26px] text-ink-muted">
              <Highlighted text={entry.plaintext ?? ""} search={search} />
            </p>
          </Link>
        );
      })}
    </div>
  );
}

function Highlighted({ text, search }: { text: string; search: string }) {
  return (
    <>
      {highlight(text, search).map((part, index) =>
        part.isMatch ? (
          <mark key={index} className="bg-highlight text-ink">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
