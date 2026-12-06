import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { SearchResult } from "../types";
import { RightRailSearchPanel } from "./RightRailPanels";

const baseProps = {
  searchQuery: "",
  searchError: "",
  hasDeferredSearchFilter: false,
  searchResults: [] as SearchResult[],
  setSearchQuery: vi.fn(),
  onResultNavigate: vi.fn(),
};

describe("RightRailSearchPanel", () => {
  it("renders one query input with the syntax help instead of per-field inputs", () => {
    render(<RightRailSearchPanel {...baseProps} />);

    expect(screen.getByLabelText("Search workspace")).toBeInTheDocument();
    expect(screen.getByText("Query syntax")).toBeInTheDocument();
    expect(screen.queryByLabelText("Search by tag")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Search by title")).not.toBeInTheDocument();
  });

  it("renders a positioned syntax error", () => {
    render(
      <RightRailSearchPanel
        {...baseProps}
        searchError="missing closing parenthesis (at character 7)"
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("at character 7");
  });

  it("renders matching results once a query is active", () => {
    render(
      <RightRailSearchPanel
        {...baseProps}
        searchQuery="title:parser"
        hasDeferredSearchFilter
        searchResults={[
          {
            id: "note-1",
            type: "note",
            description: "Backend parsing design",
            featureSlug: "notes",
            graph: "notes",
            title: "Parser Architecture",
            path: "data/content/notes/parser.md",
            snippet: "Tokenizer internals and parsing details.",
          },
        ]}
      />,
    );

    expect(screen.getByText("Tokenizer internals and parsing details.")).toBeInTheDocument();
    // Keywords from the query are highlighted wherever they appear in a result.
    const marks = Array.from(document.querySelectorAll("mark.search-term-match"));
    expect(marks.length).toBeGreaterThan(0);
    expect(marks.every((mark) => mark.textContent?.toLowerCase() === "parser")).toBe(true);
  });
});
