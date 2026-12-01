import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GraphTree } from "./GraphTree";
import { SidebarProvider } from "./ui/sidebar";

const graphTree = {
  home: {
    id: "home",
    type: "home",
    title: "Home",
    description: "",
    path: "data/home.md",
    body: "# Home\n",
  },
  graphs: [
    {
      graphPath: "execution",
      displayName: "Execution",
      directCount: 1,
      totalCount: 1,
      hasChildren: false,
      countLabel: "1 direct / 1 total",
      files: [
        {
          id: "note-1",
          type: "note",
          title: "Overview",
          path: "data/content/execution/overview.md",
          fileName: "overview.md",
        },
      ],
    },
    {
      graphPath: "release",
      displayName: "Release",
      directCount: 1,
      totalCount: 1,
      hasChildren: false,
      countLabel: "1 direct / 1 total",
      files: [
        {
          id: "note-2",
          type: "note",
          title: "Ship",
          path: "data/content/release/ship.md",
          fileName: "ship.md",
        },
      ],
    },
  ],
};

function createDataTransfer(): DataTransfer {
  return {
    dropEffect: "none",
    effectAllowed: "all",
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    types: [],
    clearData: vi.fn(),
    getData: vi.fn(() => ""),
    setData: vi.fn(),
    setDragImage: vi.fn(),
  } as unknown as DataTransfer;
}

describe("GraphTree", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("moves a dragged file onto another graph row", async () => {
    const onMoveNode = vi.fn();
    const dataTransfer = createDataTransfer();
    const user = userEvent.setup();

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={graphTree}
          activeSurface={{ kind: "graph", graphPath: "execution" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={onMoveNode}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
        />
      </SidebarProvider>,
    );
    
    // Graphs start collapsed — expand Execution to see its files.
    const executionRow = screen.getByText("Execution").closest("li");
    await user.click(within(executionRow!).getByRole("button", { name: "Expand" }));

    const fileButton = screen.getByRole("button", { name: /overview\.md/i });
    const fileRow = fileButton.closest("li");
    const targetGraphRow = screen.getByText("Release").closest("li");
    expect(fileRow).not.toBeNull();
    expect(targetGraphRow).not.toBeNull();

    fireEvent.dragStart(fileRow!, { dataTransfer });
    fireEvent.dragEnter(targetGraphRow!, { dataTransfer });
    fireEvent.dragOver(targetGraphRow!, { dataTransfer });
    fireEvent.drop(targetGraphRow!, { dataTransfer });

    expect(onMoveNode).toHaveBeenCalledWith(
      expect.objectContaining({ id: "note-1", fileName: "overview.md" }),
      "execution",
      "release",
    );
  });

  it("expands a collapsed target graph after drop", async () => {
    const onMoveNode = vi.fn();
    const dataTransfer = createDataTransfer();
    const user = userEvent.setup();

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={graphTree}
          activeSurface={{ kind: "graph", graphPath: "execution" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={onMoveNode}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
        />
      </SidebarProvider>,
    );
    
    // Graphs start collapsed — expand both graphs to see their files.
    const execRow = screen.getByText("Execution").closest("li");
    await user.click(within(execRow!).getByRole("button", { name: "Expand" }));
    const relRow = screen.getByText("Release").closest("li");
    await user.click(within(relRow!).getByRole("button", { name: "Expand" }));
    expect(screen.getByRole("button", { name: /ship\.md/i })).toBeInTheDocument();

    const releaseRow = screen.getByText("Release").closest("li");
    expect(releaseRow).not.toBeNull();
    const collapseReleaseButton = within(releaseRow!).getByRole("button", { name: "Collapse" });
    fireEvent.click(collapseReleaseButton);
    expect(screen.queryByRole("button", { name: /ship\.md/i })).toBeNull();

    const fileButton = screen.getByRole("button", { name: /overview\.md/i });
    const fileRow = fileButton.closest("li");
    const targetGraphRow = screen.getByText("Release").closest("li");
    expect(fileRow).not.toBeNull();
    expect(targetGraphRow).not.toBeNull();

    fireEvent.dragStart(fileRow!, { dataTransfer });
    fireEvent.dragEnter(targetGraphRow!, { dataTransfer });
    fireEvent.dragOver(targetGraphRow!, { dataTransfer });
    fireEvent.drop(targetGraphRow!, { dataTransfer });

    expect(screen.getByRole("button", { name: /ship\.md/i })).toBeInTheDocument();
  });

  it("triggers graph zip download from graph row actions", async () => {
    const onDownloadGraph = vi.fn();
    const user = userEvent.setup();

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={graphTree}
          activeSurface={{ kind: "graph", graphPath: "execution" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={() => undefined}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={onDownloadGraph}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
        />
      </SidebarProvider>,
    );
    
    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Download as zip" }));

    expect(onDownloadGraph).toHaveBeenCalledWith("execution");
  });

  it("shows a violation badge on graph rows and hides it for clean graphs", () => {
    const treeWithViolations = {
      ...graphTree,
      graphs: [
        {
          ...graphTree.graphs[0]!,
          errorCount: 2,
          warningCount: 1,
        },
        {
          ...graphTree.graphs[1]!,
        },
      ],
    };

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={treeWithViolations}
          activeSurface={{ kind: "graph", graphPath: "execution" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={() => undefined}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
        />
      </SidebarProvider>,
    );

    // Errors take precedence: the Execution row shows the error count as a red pill.
    const executionRow = screen.getByText("Execution").closest("li");
    expect(executionRow).not.toBeNull();
    const badge = within(executionRow!).getByRole("button", {
      name: /Open edge violations for Execution: 2 edge-type errors, 1 warning/,
    });
    expect(badge).toBeInTheDocument();
    expect(badge.classList.contains("graph-tree-violation-badge-error")).toBe(true);
    expect(badge.textContent).toContain("2");

    // The clean Release row renders no badge.
    const releaseRow = screen.getByText("Release").closest("li");
    expect(releaseRow).not.toBeNull();
    expect(within(releaseRow!).queryByRole("button", { name: /edge violations/i })).toBeNull();
  });

  it("jumps to the violations sidebar when the badge is clicked, without selecting the graph row", async () => {
    const onOpenGraphViolations = vi.fn();
    const onSelectGraph = vi.fn();
    const treeWithViolations = {
      ...graphTree,
      graphs: [
        {
          ...graphTree.graphs[0]!,
          errorCount: 2,
          warningCount: 1,
        },
        {
          ...graphTree.graphs[1]!,
        },
      ],
    };
    const user = userEvent.setup();

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={treeWithViolations}
          activeSurface={{ kind: "graph", graphPath: "release" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={onSelectGraph}
          onOpenGraphViolations={onOpenGraphViolations}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={() => undefined}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
        />
      </SidebarProvider>,
    );

    const executionRow = screen.getByText("Execution").closest("li");
    expect(executionRow).not.toBeNull();
    await user.click(within(executionRow!).getByRole("button", { name: /Open edge violations for Execution/ }));

    expect(onOpenGraphViolations).toHaveBeenCalledTimes(1);
    expect(onOpenGraphViolations).toHaveBeenCalledWith("execution");
    // The badge is a sibling of the row button: clicking it must not also select the graph.
    expect(onSelectGraph).not.toHaveBeenCalled();
  });

  it("expands and scrolls to the graph requested via revealGraphPath", async () => {
    let scrolledTo: string | null = null;
    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function scrollSpyMock(this: HTMLElement) {
      scrolledTo = this.getAttribute("data-graph-path");
    });
    const onGraphRevealed = vi.fn();

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={graphTree}
          activeSurface={{ kind: "graph", graphPath: "release" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={() => undefined}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
          revealGraphPath="execution"
          onGraphRevealed={onGraphRevealed}
        />
      </SidebarProvider>,
    );

    // The requested graph is expanded without a manual Expand click.
    const executionRow = screen.getByText("Execution").closest("li");
    expect(executionRow).not.toBeNull();
    await waitFor(() => {
      expect(within(executionRow as HTMLElement).getByRole("button", { name: "Collapse" })).toBeInTheDocument();
    });
    // File rows render as siblings of the graph row li: expanded content is visible globally.
    expect(screen.getByRole("button", { name: /overview\.md/i })).toBeInTheDocument();
    // The row is scrolled into view and the reveal is reported exactly once.
    await waitFor(() => expect(onGraphRevealed).toHaveBeenCalledTimes(1));
    expect(scrolledTo).toBe("execution");
    scrollSpy.mockRestore();
  });

  it("collapses the tree when the workspace changes and restores that workspace's opened graphs", async () => {
    const user = userEvent.setup();
    const otherGraphTree = {
      ...graphTree,
      graphs: [
        {
          graphPath: "research",
          displayName: "Research",
          directCount: 1,
          totalCount: 1,
          hasChildren: false,
          countLabel: "1 direct / 1 total",
          files: [
            {
              id: "note-3",
              type: "note" as const,
              title: "Sources",
              path: "data/content/research/sources.md",
              fileName: "sources.md",
            },
          ],
        },
      ],
    };

    const renderTree = (tree: typeof graphTree, workspacePath: string) => (
      <SidebarProvider>
        <GraphTree
          graphTree={tree}
          activeSurface={{ kind: "graph", graphPath: "execution" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={() => undefined}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
          workspacePath={workspacePath}
        />
      </SidebarProvider>
    );

    const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
    const { rerender } = render(renderTree(graphTree, "/workspaces/one"));

    await waitFor(() => expect(within(row("Execution")).getByRole("button", { name: "Expand" })).toBeInTheDocument());
    await user.click(within(row("Execution")).getByRole("button", { name: "Expand" }));
    expect(within(row("Execution")).getByRole("button", { name: "Collapse" })).toBeInTheDocument();

    // A different workspace starts collapsed instead of inheriting the previous
    // workspace's collapsed paths, which left every new graph expanded.
    rerender(renderTree(otherGraphTree, "/workspaces/two"));
    await waitFor(() => expect(within(row("Research")).getByRole("button", { name: "Expand" })).toBeInTheDocument());

    await user.click(within(row("Research")).getByRole("button", { name: "Expand" }));
    expect(within(row("Research")).getByRole("button", { name: "Collapse" })).toBeInTheDocument();

    // Going back restores each workspace's own opened graphs.
    rerender(renderTree(graphTree, "/workspaces/one"));
    await waitFor(() => expect(within(row("Execution")).getByRole("button", { name: "Collapse" })).toBeInTheDocument());
    expect(within(row("Release")).getByRole("button", { name: "Expand" })).toBeInTheDocument();

    rerender(renderTree(otherGraphTree, "/workspaces/two"));
    await waitFor(() => expect(within(row("Research")).getByRole("button", { name: "Collapse" })).toBeInTheDocument());
  });

  it("offers favorites from the graph's more-actions menu, not a row button", async () => {
    const user = userEvent.setup();

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={graphTree}
          activeSurface={{ kind: "graph", graphPath: "execution" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={() => undefined}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
        />
      </SidebarProvider>,
    );

    // The star used to sit in the row and eat into the graph name's width.
    const executionRow = screen.getByText("Execution").closest("li");
    expect(executionRow).not.toBeNull();
    expect(within(executionRow!).queryByRole("button", { name: /favorites/i })).toBeNull();

    await user.click(within(executionRow!).getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add to favorites" }));

    expect(JSON.parse(window.localStorage.getItem("flow_favorite_graphs") ?? "[]")).toEqual(["execution"]);
  });

  it("unpins a graph from the Favorites row menu", async () => {
    window.localStorage.setItem("flow_favorite_graphs", JSON.stringify(["execution"]));
    const user = userEvent.setup();

    render(
      <SidebarProvider>
        <GraphTree
          graphTree={graphTree}
          activeSurface={{ kind: "graph", graphPath: "execution" }}
          selectedDocumentId=""
          onSelectHome={() => undefined}
          onSelectGraph={() => undefined}
          onOpenGraphViolations={() => undefined}
          onOpenDocument={() => undefined}
          onCreateGraph={() => undefined}
          onCreateNode={() => undefined}
          onRenameGraph={() => undefined}
          onRenameNode={() => undefined}
          onMoveNode={() => undefined}
          onMoveGraph={() => undefined}
          onDeleteNode={() => undefined}
          onDeleteGraph={() => undefined}
          onDownloadGraph={() => undefined}
          onSetGraphColor={() => undefined}
          onSetNodeColor={() => undefined}
          onSetGraphCanvasDisabled={() => undefined}
          onRebuildIndex={() => undefined}
        />
      </SidebarProvider>,
    );

    // The Favorites row carries the unpin action in its own menu now, not a
    // standalone star that eats the graph name's width.
    const favoritesSection = screen.getByRole("button", { name: /^Favorites/ }).closest("li");
    expect(favoritesSection).not.toBeNull();
    const favoritesRow = within(favoritesSection!).getByText("Execution").closest("li");
    expect(within(favoritesRow!).queryByRole("button", { name: /^(Add|Remove) Execution (to|from) favorites$/i })).toBeNull();

    await user.click(within(favoritesRow!).getByRole("button", { name: "More actions for Execution in Favorites" }));
    await user.click(await screen.findByRole("menuitem", { name: "Remove from favorites" }));

    expect(JSON.parse(window.localStorage.getItem("flow_favorite_graphs") ?? "[]")).toEqual([]);
    expect(within(favoritesSection!).queryByText("Execution")).toBeNull();
  });
});