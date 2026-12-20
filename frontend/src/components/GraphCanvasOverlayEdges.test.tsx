import type { Node } from "@xyflow/react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";

import { GraphCanvasOverlayEdges } from "./GraphCanvasOverlayEdges";
import type {
  GraphCanvasOverlayActions,
  GraphCanvasOverlayController,
} from "./graphCanvasOverlayController";
import type {
  EdgeTypeViolation,
  GraphCanvasEdgePayload,
  GraphCanvasFlowNodeData,
} from "../types";

function makeNode(id: string, x: number, y: number): Node<GraphCanvasFlowNodeData> {
  return {
    id,
    position: { x, y },
    width: 288,
    height: 130,
    data: {
      label: null,
      id,
      type: "task",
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
    exportNodePdf: noop,
    runCommandTask: noop,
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
    createGraphDocument: noop,
  };
}

const baseEdge: GraphCanvasEdgePayload = {
  id: "link:task-a:note-a",
  source: "task-a",
  target: "note-a",
  kind: "link",
  context: "",
  relationships: ["depends-on"],
};

const warningViolation: EdgeTypeViolation = {
  path: "data/content/demo/task-a.md",
  graph: "demo",
  fromID: "task-a",
  fromType: "task",
  toID: "note-a",
  toType: "note",
  relationship: "depends-on",
  severity: "warning",
  message: "depends-on targets a note; use relates-to for contextual notes",
  fixTags: ["relates-to"],
};

function makeController(overrides?: {
  edges?: GraphCanvasEdgePayload[];
  violations?: EdgeTypeViolation[];
  quickFixEdge?: GraphCanvasOverlayActions["quickFixEdge"];
  openEdgeContextMenu?: GraphCanvasOverlayActions["openEdgeContextMenu"];
  handleDeleteEdge?: GraphCanvasOverlayActions["handleDeleteEdge"];
}): GraphCanvasOverlayController {
  const actions = makeActions();
  return {
    state: {
      edges: overrides?.edges ?? [baseEdge],
      edgeViolations: overrides?.violations ?? [warningViolation],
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
      canvasContextMenu: null,
      nodeContextMenu: null,
      edgeContextMenu: null,
      connectingFrom: null,
      connectingPointerPos: null,
      connectingStartPos: null,
    },
    actions: overrides?.quickFixEdge
      ? { ...actions, quickFixEdge: overrides.quickFixEdge }
      : overrides?.openEdgeContextMenu || overrides?.handleDeleteEdge
        ? {
            ...actions,
            openEdgeContextMenu: overrides.openEdgeContextMenu ?? actions.openEdgeContextMenu,
            handleDeleteEdge: overrides.handleDeleteEdge ?? actions.handleDeleteEdge,
          }
        : actions,
  };
}

function makeShellRef(width: number, height: number): RefObject<HTMLDivElement | null> {
  const shell = document.createElement("div");
  Object.defineProperty(shell, "clientWidth", { value: width });
  Object.defineProperty(shell, "clientHeight", { value: height });
  return { current: shell };
}

describe("GraphCanvasOverlayEdges viewport culling", () => {
  it("drops edge paths that are far outside the measured viewport", () => {
    const controller = makeController();
    const graphCanvasShellRef = makeShellRef(800, 600);
    const { container, rerender } = render(
      <GraphCanvasOverlayEdges controller={controller} graphCanvasShellRef={graphCanvasShellRef} />,
    );

    expect(container.querySelector("path[stroke='transparent']")).not.toBeNull();

    rerender(
      <GraphCanvasOverlayEdges
        controller={{
          ...controller,
          state: { ...controller.state, rfViewport: { x: -100_000, y: -100_000, zoom: 1 } },
        }}
        graphCanvasShellRef={graphCanvasShellRef}
      />,
    );

    expect(container.querySelector("path[stroke='transparent']")).toBeNull();
  });

  it("renders edges when the shell has not been measured yet", () => {
    const controller = makeController();
    const { container } = render(
      <GraphCanvasOverlayEdges
        controller={{ ...controller, state: { ...controller.state, rfViewport: { x: -100_000, y: -100_000, zoom: 1 } } }}
        graphCanvasShellRef={makeShellRef(0, 0)}
      />,
    );

    expect(container.querySelector("path[stroke='transparent']")).not.toBeNull();
  });

  it("redraws the edge path after a node moves", () => {
    const controller = makeController();
    const { container, rerender } = render(
      <GraphCanvasOverlayEdges controller={controller} graphCanvasShellRef={makeShellRef(800, 600)} />,
    );
    const before = container.querySelector("path[stroke='transparent']")?.getAttribute("d");

    rerender(
      <GraphCanvasOverlayEdges
        controller={{
          ...controller,
          state: {
            ...controller.state,
            graphCanvasNodes: [
              makeNode("task-a", 0, 0),
              makeNode("note-a", 400, 260),
            ],
          },
        }}
        graphCanvasShellRef={makeShellRef(800, 600)}
      />,
    );
    const after = container.querySelector("path[stroke='transparent']")?.getAttribute("d");

    expect(before).toBeTruthy();
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
  });
});

describe("GraphCanvasOverlayEdges quick-fix pill", () => {
  it("renders a fix pill for a violating edge with the suggested tag", () => {
    const controller = makeController();
    render(<GraphCanvasOverlayEdges controller={controller} />);

    const pill = screen.getByRole("button", { name: /quick fix: depends-on targets a note/i });
    expect(pill).toHaveTextContent("→ relates-to");
    expect(pill.className).toContain("graph-canvas-quickfix-warn");
  });

  it("renders the error variant for error violations", () => {
    const controller = makeController({
      violations: [{ ...warningViolation, severity: "error", message: "bad edge" }],
    });
    render(<GraphCanvasOverlayEdges controller={controller} />);

    const pill = screen.getByRole("button", { name: /quick fix: bad edge/i });
    expect(pill.className).toContain("graph-canvas-quickfix-error");
  });

  it("applies the fix with the offending tag replaced when clicked", () => {
    const quickFixEdge = vi.fn().mockResolvedValue(undefined);
    const controller = makeController({ quickFixEdge });
    render(<GraphCanvasOverlayEdges controller={controller} />);

    fireEvent.click(screen.getByRole("button", { name: /quick fix/i }));

    expect(quickFixEdge).toHaveBeenCalledTimes(1);
    expect(quickFixEdge).toHaveBeenCalledWith(
      {
        sourceId: "task-a",
        targetId: "note-a",
        context: "",
        relationships: ["depends-on"],
      },
      warningViolation,
    );
  });

  it("renders no pill when the edge has no violations", () => {
    const controller = makeController({ violations: [] });
    render(<GraphCanvasOverlayEdges controller={controller} />);

    expect(screen.queryByRole("button", { name: /quick fix/i })).toBeNull();
  });

  it("renders no pill for reference edges", () => {
    const referenceEdge: GraphCanvasEdgePayload = {
      id: "ref:task-a:note-a",
      source: "task-a",
      target: "note-a",
      kind: "reference",
    };
    const controller = makeController({ edges: [referenceEdge] });
    render(<GraphCanvasOverlayEdges controller={controller} />);

    expect(screen.queryByRole("button", { name: /quick fix/i })).toBeNull();
  });

  it("opens the context menu on right-click instead of deleting", () => {
    const openEdgeContextMenu = vi.fn();
    const handleDeleteEdge = vi.fn().mockResolvedValue(undefined);
    const controller = makeController({ openEdgeContextMenu, handleDeleteEdge });
    const { container } = render(<GraphCanvasOverlayEdges controller={controller} />);

    const hitArea = container.querySelector("path[stroke='transparent']");
    expect(hitArea).not.toBeNull();
    fireEvent.contextMenu(hitArea as Element);

    expect(openEdgeContextMenu).toHaveBeenCalledTimes(1);
    expect(openEdgeContextMenu).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), "link:task-a:note-a");
    expect(handleDeleteEdge).not.toHaveBeenCalled();
  });

  it("does not open the context menu for reference edges", () => {
    const openEdgeContextMenu = vi.fn();
    const referenceEdge: GraphCanvasEdgePayload = {
      id: "ref:task-a:note-a",
      source: "task-a",
      target: "note-a",
      kind: "reference",
    };
    const controller = makeController({ edges: [referenceEdge], openEdgeContextMenu });
    const { container } = render(<GraphCanvasOverlayEdges controller={controller} />);

    const hitArea = container.querySelector("path[stroke='transparent']");
    expect(hitArea).not.toBeNull();
    fireEvent.contextMenu(hitArea as Element);

    expect(openEdgeContextMenu).not.toHaveBeenCalled();
  });

  it("opens the context menu at shell-relative coordinates when the shell ref is provided", () => {
    const openEdgeContextMenu = vi.fn();
    const controller = makeController({ openEdgeContextMenu });
    const { container } = render(
      <GraphCanvasOverlayEdges
        controller={controller}
        graphCanvasShellRef={{
          current: {
            getBoundingClientRect: () => ({ left: 260, top: 120, width: 800, height: 600, right: 1060, bottom: 720, x: 260, y: 120, toJSON: () => ({}) }),
          } as unknown as HTMLDivElement,
        }}
      />,
    );

    const hitArea = container.querySelector("path[stroke='transparent']");
    expect(hitArea).not.toBeNull();
    fireEvent.contextMenu(hitArea as Element, { clientX: 400, clientY: 300 });

    expect(openEdgeContextMenu).toHaveBeenCalledTimes(1);
    expect(openEdgeContextMenu).toHaveBeenCalledWith(140, 180, "link:task-a:note-a");
  });

  it("falls back to viewport coordinates when no shell ref is available", () => {
    const openEdgeContextMenu = vi.fn();
    const controller = makeController({ openEdgeContextMenu });
    const { container } = render(<GraphCanvasOverlayEdges controller={controller} />);

    const hitArea = container.querySelector("path[stroke='transparent']");
    expect(hitArea).not.toBeNull();
    fireEvent.contextMenu(hitArea as Element, { clientX: 400, clientY: 300 });

    expect(openEdgeContextMenu).toHaveBeenCalledTimes(1);
    expect(openEdgeContextMenu).toHaveBeenCalledWith(400, 300, "link:task-a:note-a");
  });
});
