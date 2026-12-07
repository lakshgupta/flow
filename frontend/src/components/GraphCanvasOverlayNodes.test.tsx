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
    onNodeResizePreview: noop,
    onNodeResizeCommit: noop,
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
