import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RightRailInfoPanel } from "./RightRailInfoPanel";
import { loadBacklinks } from "../lib/api";
import type { DocumentResponse, GraphTreeResponse } from "../types";

vi.mock("../lib/api", () => ({
  loadBacklinks: vi.fn(),
}));

const document: DocumentResponse = {
  id: "note-target",
  type: "note",
  featureSlug: "notes",
  graph: "notes",
  title: "Target Note",
  description: "The note being inspected.",
  path: "notes/target.md",
  tags: ["research"],
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-06T12:30:00Z",
  body: "A short body with five words.",
  links: [],
  incomingLinks: [],
  inlineReferences: [
    {
      token: "[[note-mentioned]]",
      raw: "[[note-mentioned]]",
      targetId: "note-mentioned",
      targetType: "note",
      targetGraph: "notes",
      targetTitle: "Mentioned Note",
      targetPath: "notes/mentioned.md",
      targetBreadcrumb: "Notes / Mentioned Note",
    },
  ],
};

const graphTree: GraphTreeResponse = {
  home: { id: "home", type: "home", title: "Home", description: "", path: "home.md", body: "" },
  graphs: [
    {
      graphPath: "notes",
      displayName: "notes",
      directCount: 2,
      totalCount: 2,
      hasChildren: false,
      countLabel: "2 notes",
      files: [
        { id: "note-target", type: "note", title: "Target Note", path: "notes/target.md", fileName: "target.md" },
        { id: "note-source", type: "note", title: "Source Note", path: "notes/source.md", fileName: "source.md" },
      ],
    },
  ],
};

describe("RightRailInfoPanel", () => {
  beforeEach(() => {
    vi.mocked(loadBacklinks).mockReset();
  });

  it("shows document context and navigates to a backlink", async () => {
    vi.mocked(loadBacklinks).mockResolvedValue([
      { id: "note-source", type: "note", graph: "notes", title: "Source Note", path: "notes/source.md" },
    ]);
    const onInspectDocument = vi.fn();
    const onOpenGraph = vi.fn();

    render(
      <RightRailInfoPanel
        document={document}
        graphTree={graphTree}
        links={{
          outgoing: [],
          incoming: [{ nodeId: "note-source", context: "source context", graphPath: "notes" }],
        }}
        onInspectDocument={onInspectDocument}
        onOpenGraph={onOpenGraph}
      />,
    );

    expect(screen.getByText("Note · notes")).toBeInTheDocument();
    expect(screen.getByText("research")).toBeInTheDocument();
    expect(screen.getByText("6")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Source Note/ })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Source Note/ }));
    expect(onInspectDocument).toHaveBeenCalledWith("note-source", "notes");

    fireEvent.click(screen.getByRole("button", { name: "notes" }));
    expect(onOpenGraph).toHaveBeenCalledWith("notes");
  });

  it("shows an empty state without a document", () => {
    render(
      <RightRailInfoPanel
        document={null}
        graphTree={null}
        links={{ outgoing: [], incoming: [] }}
        onInspectDocument={() => {}}
        onOpenGraph={() => {}}
      />,
    );

    expect(screen.getByText("Open a document to see its context.")).toBeInTheDocument();
    expect(loadBacklinks).not.toHaveBeenCalled();
  });
});
