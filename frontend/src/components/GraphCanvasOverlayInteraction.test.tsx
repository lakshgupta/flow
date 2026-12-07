import type { Node } from "@xyflow/react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GraphCanvasOverlayInteraction } from "./GraphCanvasOverlayInteraction";
import type {
  GraphCanvasOverlayActions,
  GraphCanvasOverlayController,
} from "./graphCanvasOverlayController";
import type { EdgeTypeViolation, GraphCanvasFlowNodeData } from "../types";

function makeNode(id: string, x: number, y: number, nodeType = "task"): Node<GraphCanvasFlowNodeData> {
  return {
    id,
    position: { x, y },
    width: 288,
    height: 130,
    data: {
      label: null,
      id,
      type: nodeType,
      shape: "card",
      title: id,
      description: "",
      graph: "demo",
      featureSlug: "demo",
      fileName: `${id}.md`,
      positionPersisted: false,
      isCanvasSelected: false,
      isPanelDocument: false,
    },
  } as Node<GraphCanvasFlowNodeData>;
}

function makeActions(): GraphCanvasOverlayActions {
  const noop = vi.fn();
  return {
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
    onNodeDescriptionSave: noop,
    onNodeTitleSave: noop,
    onNodeBodySave: noop,
    openNodeInRightRail: noop,
    openNodeInFullView: noop,
    onNodeStatusChange: noop,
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
}

function makeViolation(id: string): EdgeTypeViolation {
  return {
    path: `data/content/demo/${id}.md`,
    graph: "demo",
    fromID: "task-a",
    fromType: "task",
    toID: "note-a",
    toType: "note",
    relationship: "depends-on",
    severity: "warning",
    message: `${id} violation`,
    fixTags: ["relates-to"],
  };
}

function makeController(overrides?: {
  canvasContextMenu?: { x: number; y: number } | null;
  violations?: EdgeTypeViolation[];
  fixAllEdgeViolations?: GraphCanvasOverlayActions["fixAllEdgeViolations"];
  nodeContextMenu?: { x: number; y: number; nodeId: string } | null;
  edgeContextMenu?: { x: number; y: number; edgeId: string } | null;
  exportNodePdf?: GraphCanvasOverlayActions["exportNodePdf"];
  deleteEdgeFromContextMenu?: GraphCanvasOverlayActions["deleteEdgeFromContextMenu"];
}): GraphCanvasOverlayController {
  const actions = makeActions();
  return {
    state: {
      edges: [],
      edgeViolations: overrides?.violations ?? [makeViolation("one")],
      graphCanvasNodes: [makeNode("task-a", 0, 0), makeNode("note-a", 400, 0)],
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
      canvasContextMenu: overrides?.canvasContextMenu !== undefined ? overrides.canvasContextMenu : { x: 10, y: 20 },
      nodeContextMenu: overrides?.nodeContextMenu !== undefined ? overrides.nodeContextMenu : null,
      edgeContextMenu: overrides?.edgeContextMenu !== undefined ? overrides.edgeContextMenu : null,
      connectingFrom: null,
      connectingPointerPos: null,
      connectingStartPos: null,
    },
    actions: overrides?.fixAllEdgeViolations || overrides?.exportNodePdf || overrides?.deleteEdgeFromContextMenu
      ? {
          ...actions,
          fixAllEdgeViolations: overrides?.fixAllEdgeViolations ?? actions.fixAllEdgeViolations,
          exportNodePdf: overrides?.exportNodePdf ?? actions.exportNodePdf,
          deleteEdgeFromContextMenu: overrides?.deleteEdgeFromContextMenu ?? actions.deleteEdgeFromContextMenu,
        }
      : actions,
  };
}

describe("GraphCanvasOverlayInteraction fix-all context menu entry", () => {
  it("renders the Fix all violations entry with the violation count", () => {
    const controller = makeController({ violations: [makeViolation("one"), makeViolation("two")] });
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    expect(screen.getByRole("button", { name: "Fix all violations (2)" })).toBeInTheDocument();
  });

  it("applies all fixes and closes the menu when clicked", () => {
    const closeCanvasContextMenu = vi.fn();
    const fixAllEdgeViolations = vi.fn().mockResolvedValue(undefined);
    const controller = makeController({ fixAllEdgeViolations });
    controller.actions.closeCanvasContextMenu = closeCanvasContextMenu;
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    fireEvent.click(screen.getByRole("button", { name: "Fix all violations (1)" }));

    expect(fixAllEdgeViolations).toHaveBeenCalledTimes(1);
    expect(closeCanvasContextMenu).toHaveBeenCalledTimes(1);
  });

  it("hides the entry when there are no violations", () => {
    const controller = makeController({ violations: [] });
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    expect(screen.queryByRole("button", { name: /fix all violations/i })).toBeNull();
  });

  it("renders nothing when the canvas context menu is closed", () => {
    const controller = makeController({ canvasContextMenu: null });
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    expect(screen.queryByRole("button", { name: /fix all violations/i })).toBeNull();
  });
});

describe("GraphCanvasOverlayInteraction node context menu open actions", () => {
  it("opens the node in the right pane", () => {
    const openNodeInRightRail = vi.fn();
    const controller = makeController({ nodeContextMenu: { x: 30, y: 40, nodeId: "task-a" } });
    controller.actions.openNodeInRightRail = openNodeInRightRail;
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    fireEvent.click(screen.getByRole("button", { name: "Open in right pane" }));

    expect(openNodeInRightRail).toHaveBeenCalledWith("task-a");
  });

  it("opens the node in the full view", () => {
    const openNodeInFullView = vi.fn();
    const controller = makeController({ nodeContextMenu: { x: 30, y: 40, nodeId: "task-a" } });
    controller.actions.openNodeInFullView = openNodeInFullView;
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    fireEvent.click(screen.getByRole("button", { name: "Open full view" }));

    expect(openNodeInFullView).toHaveBeenCalledWith("task-a");
  });
});

describe("GraphCanvasOverlayInteraction node context menu PDF export", () => {
  it("exports the node as PDF when the entry is clicked", () => {
    const exportNodePdf = vi.fn();
    const controller = makeController({
      nodeContextMenu: { x: 30, y: 40, nodeId: "task-a" },
      exportNodePdf,
    });
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    fireEvent.click(screen.getByRole("button", { name: "Export as PDF" }));

    expect(exportNodePdf).toHaveBeenCalledWith("task-a");
  });
});

describe("GraphCanvasOverlayInteraction node context menu run section", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function makeCommandNode(id: string): Node<GraphCanvasFlowNodeData> {
    const node = makeNode(id, 0, 0, "command");
    return node;
  }

  it("renders the Run section with the command node's tasks", async () => {
    const controller = makeController({
      nodeContextMenu: { x: 30, y: 40, nodeId: "cmd-a" },
    });
    controller.state.graphCanvasNodes = [makeCommandNode("cmd-a")];
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ tasks: [{ name: "deploy", desc: "Ship it" }, { name: "default", desc: "" }] }),
    })));
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    expect(await screen.findByRole("button", { name: "deploy" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "default" })).toBeInTheDocument();
    expect(screen.getByText("Run")).toBeInTheDocument();
  });

  it("fires runCommandTask with the node id and selected task name", async () => {
    const runCommandTask = vi.fn();
    const controller = makeController({
      nodeContextMenu: { x: 30, y: 40, nodeId: "cmd-a" },
    });
    controller.state.graphCanvasNodes = [makeCommandNode("cmd-a")];
    controller.actions.runCommandTask = runCommandTask;
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ tasks: [{ name: "deploy", desc: "Ship it" }] }),
    })));
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    fireEvent.click(await screen.findByRole("button", { name: "deploy" }));

    expect(runCommandTask).toHaveBeenCalledWith("cmd-a", "deploy");
  });

  it("hides the Run section for non-command nodes", () => {
    const controller = makeController({
      nodeContextMenu: { x: 30, y: 40, nodeId: "task-a" },
    });
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("fetch must not be called for non-command nodes");
    }));
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    expect(screen.queryByText("Run")).toBeNull();
    expect(screen.queryByRole("button", { name: "deploy" })).toBeNull();
  });
});

describe("GraphCanvasOverlayInteraction edge context menu", () => {
  it("renders the edge menu with a Delete edge option for the open edge", () => {
    const controller = makeController({
      edgeContextMenu: { x: 20, y: 30, edgeId: "link:task-a:note-a" },
    });
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    expect(screen.getByText("Edge")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete edge" })).toBeInTheDocument();
  });

  it("deletes via the bridge with the edge id and closes the menu", () => {
    const deleteEdgeFromContextMenu = vi.fn();
    const controller = makeController({
      edgeContextMenu: { x: 20, y: 30, edgeId: "link:task-a:note-a" },
      deleteEdgeFromContextMenu,
    });
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete edge" }));

    expect(deleteEdgeFromContextMenu).toHaveBeenCalledTimes(1);
    expect(deleteEdgeFromContextMenu).toHaveBeenCalledWith("link:task-a:note-a");
  });

  it("closes the menu when the close button is clicked", () => {
    const closeEdgeContextMenu = vi.fn();
    const controller = makeController({
      edgeContextMenu: { x: 20, y: 30, edgeId: "link:task-a:note-a" },
    });
    controller.actions.closeEdgeContextMenu = closeEdgeContextMenu;
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    fireEvent.click(screen.getByRole("button", { name: "Close edge menu" }));

    expect(closeEdgeContextMenu).toHaveBeenCalledTimes(1);
  });

  it("renders no edge menu when none is open", () => {
    const controller = makeController();
    render(<GraphCanvasOverlayInteraction controller={controller} />);

    expect(screen.queryByText("Edge")).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete edge" })).toBeNull();
  });
});
