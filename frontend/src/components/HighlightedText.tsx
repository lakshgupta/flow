import { memo, useMemo } from "react";

import { searchHighlightTerms } from "../lib/searchQueryTerms";

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Renders `text` with every keyword from `query` wrapped in a pastel-yellow
 * `<mark>`. The query is the workspace search string, so field prefixes and
 * operators are stripped by `searchHighlightTerms` before matching.
 */
function HighlightedTextComponent({ text, query }: { text: string; query: string }) {
  const parts = useMemo(() => {
    const terms = searchHighlightTerms(query);
    if (text === "" || terms.length === 0) return null;
    // Longest term first so `parser` does not pre-empt `parser budget`.
    const pattern = terms
      .slice()
      .sort((a, b) => b.length - a.length)
      .map(escapeForRegExp)
      .join("|");
    return text.split(new RegExp(`(${pattern})`, "gi"));
  }, [text, query]);

  if (parts === null) return <>{text}</>;

  // split() with one capture group interleaves text and matches: odd indexes
  // are the captured keywords.
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="search-term-match">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

export const HighlightedText = memo(HighlightedTextComponent);
