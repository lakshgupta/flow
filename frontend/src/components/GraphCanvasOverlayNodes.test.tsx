import type { Node } from "@xyflow/react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { GraphCanvasOverlayNodes } from "./GraphCanvasOverlayNodes";
import type {
  GraphCanvasOverlayActions,
  GraphCanvasOverlayController,
} from "./graphCanvasOverlayController";
import type { GraphCanvasFlowNodeData } from "../types";

function makeNode(id: string, type: string, overrides?: Partial<GraphCanvasFlowNodeData>): Node<GraphCanvasFlowNodeData> {
  return {
    id,
    position: { x: 0, y: 0 },
    width: 288,
    height: 130,
    data: {
      label: null,
      id,
      type,
      shape: "card",
      title: id,
      description: "",
      graph: "demo",
      featureSlug: "demo",
      fileName: `${id}.md`,
      positionPersisted: false,
      isCanvasSelected: false,
      isPanelDocument: false,
      ...overrides,
    },
  } as Node<GraphCanvasFlowNodeData>;
}

function makeController(
  node: Node<GraphCanvasFlowNodeData>,
  onStatusChange: GraphCanvasOverlayActions["onNodeStatusChange"],
  overrides?: {
    onNodeTitleSave?: GraphCanvasOverlayActions["onNodeTitleSave"];
    onNodeDescriptionSave?: GraphCanvasOverlayActions["onNodeDescriptionSave"];
    onNodeBodySave?: GraphCanvasOverlayActions["onNodeBodySave"];
    onNodeResizePreview?: GraphCanvasOverlayActions["onNodeResizePreview"];
    onNodeResizeCommit?: GraphCanvasOverlayActions["onNodeResizeCommit"];
  },
): GraphCanvasOverlayController {
  const noop = vi.fn();
  const actions: GraphCanvasOverlayActions = {
    clearEdgeClickTimer: noop,
    selectEdge: noop,
    handleGraphCanvasEdgeClick: noop,
    handleGraphCanvasEdgeHover: noop,
    clearHoveredEdgeTooltip: noop,
    handleGraphCanvasEdgeDoubleClick: noop,
    setEdgeToolbarState: noop,
    persistEdgeToolbar: vi.fn().mockResolvedValue(undefined),
    quickFixEdge: vi.fn().mockResolvedValue(undefined),
    fixAllEdgeViolations: vi.fn().mockResolvedValue(undefined),
    handleDeleteEdge: noop,
    onNodeClick: noop,
    onNodeDoubleClick: noop,
    onNodePointerDown: noop,
    onHandlePointerDown: noop,
    onNodeDescriptionSave: overrides?.onNodeDescriptionSave ?? noop,
    onNodeTitleSave: overrides?.onNodeTitleSave ?? noop,
    onNodeBodySave: overrides?.onNodeBodySave ?? noop,
    openNodeInRightRail: noop,
    openNodeInFullView: noop,
    onNodeStatusChange: onStatusChange,
    onNodeResizePreview: overrides?.onNodeResizePreview ?? noop,
    onNodeResizeCommit: overrides?.onNodeResizeCommit ?? noop,
    onBringNodeToFront: noop,
    onSendNodeToBack: noop,
    onMerge: noop,
    onCreateSection: noop,
    onRenameSection: noop,
    onDeleteSection: noop,
    closeCanvasContextMenu: noop,
    openNodeContextMenu: noop,
    closeNodeContextMenu: noop,
    openEdgeContextMenu: noop,
    closeEdgeContextMenu: noop,
    deleteEdgeFromContextMenu: noop,
    setNodeColor: noop,
    deleteNode: noop,
    exportNodePdf: noop,
    runCommandTask: noop,
    createGraphDocument: noop,
  };
  return {
    state: {
      edges: [],
      edgeViolations: [],
      graphCanvasNodes: [node],
      rfViewport: { x: 0, y: 0, zoom: 1 },
      intersectingNodeIds: [],
      intersectingSourceNodeId: null,
      selectedCanvasNodeId: "",
      selectedEdgeId: "",
      hoveredEdgeTooltip: null,
      edgeToolbar: null,
      relationshipTagCatalog: [],
      shiftSelectedNodes: [],
      sections: [],
      connectingTarget: null,
      canvasContextMenu: null,
      nodeContextMenu: null,
      edgeContextMenu: null,
      connectingFrom: null,
      connectingPointerPos: null,
      connectingStartPos: null,
    },
    actions,
  };
}

describe("GraphCanvasOverlayNodes task status dropdown", () => {
  it("renders a status select on task nodes with the current status selected", () => {
    const controller = makeController(
      makeNode("task-a", "task", { status: "Running" }),
      vi.fn(),
    );
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const select = screen.getByLabelText("Status for task-a");
    expect(select).toBeInstanceOf(HTMLSelectElement);
    expect((select as HTMLSelectElement).value).toBe("Running");
  });

  it("does not render a status select on non-task nodes", () => {
    const controller = makeController(makeNode("note-a", "note"), vi.fn());
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    expect(screen.queryByLabelText("Status for note-a")).toBeNull();
  });

  it("fires onNodeStatusChange when a new status is picked", () => {
    const onStatusChange = vi.fn();
    const controller = makeController(makeNode("task-a", "task", { status: "Ready" }), onStatusChange);
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const select = screen.getByLabelText("Status for task-a");
    fireEvent.change(select, { target: { value: "Done" } });
    expect(onStatusChange).toHaveBeenCalledWith("task-a", "Done");
  });

  it("lets the user clear the status back to none", () => {
    const onStatusChange = vi.fn();
    const controller = makeController(makeNode("task-a", "task", { status: "Done" }), onStatusChange);
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const select = screen.getByLabelText("Status for task-a");
    fireEvent.change(select, { target: { value: "" } });
    expect(onStatusChange).toHaveBeenCalledWith("task-a", "");
  });

  it("commits an outstanding title draft when the overlay unmounts", () => {
    const onTitleSave = vi.fn().mockResolvedValue(undefined);
    const controller = makeController(makeNode("task-a", "task", { status: "Ready", isExpanded: true }), vi.fn(), { onNodeTitleSave: onTitleSave });
    const { unmount } = render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const titleInput = screen.getByLabelText("Title for task-a");
    fireEvent.change(titleInput, { target: { value: "Renamed without blur" } });

    // Simulate the overlay being torn down before a blur event can fire
    // (surface switch, node close, tab navigation) — the draft must not be
    // lost.
    unmount();

    expect(onTitleSave).toHaveBeenCalledWith("task-a", "Renamed without blur");
  });

  it("commits an outstanding description draft when the overlay unmounts", () => {
    const onDescriptionSave = vi.fn().mockResolvedValue(undefined);
    const controller = makeController(makeNode("note-a", "note", { isExpanded: true, description: "Original" }), vi.fn(), { onNodeDescriptionSave: onDescriptionSave });
    const { unmount } = render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const descriptionInput = screen.getByLabelText("Description for note-a");
    fireEvent.change(descriptionInput, { target: { value: "Updated description" } });
    unmount();

    expect(onDescriptionSave).toHaveBeenCalledWith("note-a", "Updated description");
  });

  it("loads and saves card content inline", async () => {
    const onNodeBodySave = vi.fn();
    const controller = makeController(makeNode("note-a", "note", { isExpanded: true }), vi.fn(), { onNodeBodySave });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ body: "Original body", updatedAt: "2026-12-06T10:00:00Z" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    fireEvent.click(screen.getByRole("button", { name: "Edit content of note-a" }));
    const textarea = await screen.findByLabelText("Content for note-a");
    expect((textarea as HTMLTextAreaElement).value).toBe("Original body");

    fireEvent.change(textarea, { target: { value: "Updated body" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(onNodeBodySave).toHaveBeenCalledWith("note-a", "Updated body", "2026-12-06T10:00:00Z");
    vi.unstubAllGlobals();
  });

  it("does not fire unmount commits for nodes without drafts", () => {
    const onTitleSave = vi.fn().mockResolvedValue(undefined);
    const onDescriptionSave = vi.fn().mockResolvedValue(undefined);
    const controller = makeController(makeNode("note-a", "note", { isExpanded: true }), vi.fn(), { onNodeTitleSave: onTitleSave, onNodeDescriptionSave: onDescriptionSave });
    const { unmount } = render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    unmount();

    expect(onTitleSave).not.toHaveBeenCalled();
    expect(onDescriptionSave).not.toHaveBeenCalled();
  });
});

describe("GraphCanvasOverlayNodes card categories and shapes", () => {
  it("renders cross-graph reference nodes as circle cards without split content", () => {
    const controller = makeController(
      makeNode("note-ref", "note", { shape: "circle", width: 176, height: 176, isExpanded: true }),
      vi.fn(),
    );
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const card = document.querySelector('[data-nodeid="note-ref"] .graph-canvas-node') as HTMLElement;
    expect(card.classList.contains("graph-canvas-node-circle")).toBe(true);
    expect(card.classList.contains("graph-canvas-node-split")).toBe(false);
    expect(screen.queryByLabelText("Description for note-ref")).toBeNull();
    expect(screen.queryByLabelText("Edit content of note-ref")).toBeNull();
  });

  it("shows the graph path in the expanded split top line", () => {
    const controller = makeController(
      makeNode("task-a", "task", { isExpanded: true, graph: "design/demo" }),
      vi.fn(),
    );
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    expect(screen.getByText("design/demo")).toBeInTheDocument();
  });

  it("puts the graph name in the footer and always shows the edit pencil", () => {
    const controller = makeController(makeNode("task-a", "task", { graph: "design/demo" }), vi.fn());
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const footer = document.querySelector('[data-nodeid="task-a"] .graph-canvas-node-footer') as HTMLElement;
    expect(footer.textContent).toContain("design/demo");
    expect(screen.getByRole("button", { name: "Edit content of task-a" })).toBeInTheDocument();
  });

  it("starts inline content editing on card double-click instead of opening the document", async () => {
    const onNodeDoubleClick = vi.fn();
    const controller = makeController(makeNode("note-a", "note"), vi.fn());
    controller.actions.onNodeDoubleClick = onNodeDoubleClick;
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ body: "Body text", updatedAt: "2026-12-06T10:00:00Z" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    fireEvent.doubleClick(document.querySelector('[data-nodeid="note-a"] .graph-canvas-node') as HTMLElement);

    expect(await screen.findByLabelText("Content for note-a")).toBeInTheDocument();
    expect(onNodeDoubleClick).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("resizes a selected node from the left edge and moves its position by the size delta", () => {
    const onResizePreview = vi.fn();
    const onResizeCommit = vi.fn();
    const controller = makeController(
      makeNode("note-a", "note", { isCanvasSelected: true, width: 288, height: 150 }),
      vi.fn(),
      { onNodeResizePreview: onResizePreview, onNodeResizeCommit: onResizeCommit },
    );
    controller.state.graphCanvasNodes[0].position = { x: 100, y: 50 };
    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={{ current: null }} />);

    const leftEdge = document.querySelector('[data-nodeid="note-a"] .graph-canvas-node-resize-edge-left') as HTMLElement;
    fireEvent.pointerDown(leftEdge, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 60, clientY: 100 });
    fireEvent.pointerUp(window, { clientX: 60, clientY: 100 });

    expect(onResizePreview).toHaveBeenCalledWith("note-a", 328, 150, { x: 60, y: 50 });
    expect(onResizeCommit).toHaveBeenCalledWith("note-a", 328, 150, { x: 60, y: 50 });
  });
});

describe("GraphCanvasOverlayNodes world layer", () => {
  it("moves one world container and leaves card transforms in world space", () => {
    const controller = makeController(makeNode("note-a", "note"), vi.fn());
    controller.state.graphCanvasNodes = [{ ...controller.state.graphCanvasNodes[0], position: { x: 120, y: 80 } }];

    const { container, rerender } = render(
      <GraphCanvasOverlayNodes
        controller={{ ...controller, state: { ...controller.state, rfViewport: { x: 10, y: 20, zoom: 2 } } }}
        graphCanvasShellRef={{ current: null }}
      />,
    );

    const world = container.querySelector(".graph-canvas-overlay-world") as HTMLElement;
    expect(world.style.transform).toBe("translate(10px, 20px) scale(2)");

    const card = container.querySelector('[data-nodeid="note-a"]') as HTMLElement;
    expect(card.style.transform).toBe("translate(120px, 80px)");

    // Panning only changes the world layer, never the card transform.
    rerender(
      <GraphCanvasOverlayNodes
        controller={{ ...controller, state: { ...controller.state, rfViewport: { x: 400, y: 300, zoom: 2 } } }}
        graphCanvasShellRef={{ current: null }}
      />,
    );

    expect((container.querySelector(".graph-canvas-overlay-world") as HTMLElement).style.transform).toBe("translate(400px, 300px) scale(2)");
    expect((container.querySelector('[data-nodeid="note-a"]') as HTMLElement).style.transform).toBe("translate(120px, 80px)");
  });
});

describe("GraphCanvasOverlayNodes viewport culling", () => {
  function makeShellRef(width: number, height: number) {
    const shell = document.createElement("div");
    Object.defineProperty(shell, "clientWidth", { value: width, configurable: true });
    Object.defineProperty(shell, "clientHeight", { value: height, configurable: true });
    return { current: shell };
  }

  it("mounts only the cards inside the viewport", () => {
    const near = makeNode("note-near", "note");
    const far = {
      ...makeNode("note-far", "note"),
      position: { x: 9000, y: 9000 },
    } as Node<GraphCanvasFlowNodeData>;
    const controller = makeController(near, vi.fn());
    controller.state.graphCanvasNodes = [near, far];

    render(<GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={makeShellRef(800, 600)} />);

    expect(document.querySelector('[data-nodeid="note-near"]')).not.toBeNull();
    expect(document.querySelector('[data-nodeid="note-far"]')).toBeNull();
  });

  it("mounts the off-screen card again when it moves into view", () => {
    const near = makeNode("note-near", "note");
    const controller = makeController(near, vi.fn());
    controller.state.graphCanvasNodes = [near];

    const { rerender } = render(
      <GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={makeShellRef(800, 600)} />,
    );
    expect(document.querySelector('[data-nodeid="note-near"]')).not.toBeNull();

    // Pan the viewport far away: the card leaves the view and stops rendering.
    rerender(
      <GraphCanvasOverlayNodes
        controller={{ ...controller, state: { ...controller.state, rfViewport: { x: -40_000, y: -40_000, zoom: 1 } } }}
        graphCanvasShellRef={makeShellRef(800, 600)}
      />,
    );
    expect(document.querySelector('[data-nodeid="note-near"]')).toBeNull();

    rerender(
      <GraphCanvasOverlayNodes controller={controller} graphCanvasShellRef={makeShellRef(800, 600)} />,
    );
    expect(document.querySelector('[data-nodeid="note-near"]')).not.toBeNull();
  });
});
