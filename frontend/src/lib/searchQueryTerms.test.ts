import { describe, expect, it } from "vitest";

import { searchHighlightTerms } from "./searchQueryTerms";

describe("searchHighlightTerms", () => {
  it("keeps bare terms and drops field prefixes", () => {
    expect(searchHighlightTerms("title:parser -label:archive")).toEqual(["parser", "archive"]);
  });

  it("ignores boolean operators and range clauses", () => {
    expect(searchHighlightTerms("status:Done AND updated:[2026-09-01 TO *]")).toEqual(["Done"]);
  });

  it("keeps quoted phrases together", () => {
    expect(searchHighlightTerms('title:"retry budget" OR +tokenizer')).toEqual([
      "retry budget",
      "tokenizer",
    ]);
  });

  it("strips wildcards and grouping parentheses", () => {
    expect(searchHighlightTerms("(pars*) OR (que?ry)")).toEqual(["pars", "query"]);
  });

  it("de-duplicates case-insensitively in query order", () => {
    expect(searchHighlightTerms("Parser parser PARSER tokenizer")).toEqual(["Parser", "tokenizer"]);
  });

  it("returns nothing for an empty or operator-only query", () => {
    expect(searchHighlightTerms("   ")).toEqual([]);
    expect(searchHighlightTerms("AND NOT")).toEqual([]);
  });
});
