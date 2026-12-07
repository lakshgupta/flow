import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CommandPalette, type CommandPaletteAction } from "./CommandPalette";
import type { GraphTreeResponse, SearchResult } from "../types";

const graphTree: GraphTreeResponse = {
  home: { id: "home", type: "home", title: "Home", description: "", path: "home.md", body: "" },
  graphs: [
    {
      graphPath: "notes",
      displayName: "Notes",
      directCount: 1,
      totalCount: 1,
      hasChildren: false,
      countLabel: "1 note",
      files: [],
    },
    {
      graphPath: "inbox",
      displayName: "Inbox",
      directCount: 1,
      totalCount: 1,
      hasChildren: false,
      countLabel: "1 note",
      files: [],
    },
  ],
};

const searchResult: SearchResult = {
  id: "notes/alpha",
  type: "note",
  description: "",
  featureSlug: "notes",
  graph: "notes",
  title: "Alpha Note",
  path: "notes/alpha.md",
  snippet: "Alpha body",
};

function renderPalette(overrides: Partial<React.ComponentProps<typeof CommandPalette>> = {}) {
  const props: React.ComponentProps<typeof CommandPalette> = {
    open: true,
    mode: "commands",
    commands: [],
    graphTree,
    onOpenChange: vi.fn(),
    onOpenDocument: vi.fn(),
    onOpenGraph: vi.fn(),
    searchDocuments: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
  render(<CommandPalette {...props} />);
  return props;
}

describe("CommandPalette", () => {
  it("filters actions and runs the highlighted command with Enter", () => {
    const run = vi.fn();
    const commands: CommandPaletteAction[] = [
      {
        id: "go-pinned",
        label: "Go to Pinned blocks",
        description: "Open your pinned blocks",
        keywords: ["bookmarks"],
        kind: "navigation",
        run,
      },
      {
        id: "settings",
        label: "Open settings",
        kind: "settings",
        run: vi.fn(),
      },
    ];
    const props = renderPalette({ commands });

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "pinned" } });
    expect(screen.getByText("Go to Pinned blocks")).toBeInTheDocument();
    expect(screen.queryByText("Open settings")).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });

    expect(run).toHaveBeenCalledTimes(1);
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("lists graphs with an empty query and opens one", () => {
    const onOpenGraph = vi.fn();
    const props = renderPalette({ mode: "search", onOpenGraph });

    expect(screen.getByText("Notes")).toBeInTheDocument();
    expect(screen.queryByText("Inbox")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: /Notes/ }));

    expect(onOpenGraph).toHaveBeenCalledWith("notes");
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("searches documents and opens the selected result", async () => {
    const searchDocuments = vi.fn().mockResolvedValue([searchResult]);
    const onOpenDocument = vi.fn();
    renderPalette({ mode: "search", searchDocuments, onOpenDocument });

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "alpha" } });

    await waitFor(() => {
      expect(searchDocuments).toHaveBeenCalledWith("alpha");
    });
    const result = await screen.findByText("Alpha Note");

    fireEvent.click(result);

    expect(onOpenDocument).toHaveBeenCalledWith(searchResult);
  });
});
