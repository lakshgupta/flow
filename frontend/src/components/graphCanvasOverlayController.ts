import type { Node } from "@xyflow/react";
import type { MouseEvent, PointerEvent } from "react";

import type {
  EdgeTypeViolation,
  GraphCanvasEdgePayload,
  GraphCanvasFlowNodeData,
  GraphCanvasPosition,
  GraphCanvasSectionPayload,
  GraphCreateType,
} from "../types";

export type HoveredEdgeTooltip = {
  edgeId: string;
  context: string;
  x: number;
  y: number;
};

export type EdgeToolbarState = {
  edgeId: string;
  sourceId: string;
  targetId: string;
  x: number;
  y: number;
  context: string;
  relationships: string[];
};

export type GraphCanvasOverlayState = {
  edges: GraphCanvasEdgePayload[];
  /** Edge-type compatibility violations used to highlight violating edges on the canvas. */
  edgeViolations: EdgeTypeViolation[];
  graphCanvasNodes: Node<GraphCanvasFlowNodeData>[];
  rfViewport: { x: number; y: number; zoom: number };
  intersectingNodeIds: string[];
  intersectingSourceNodeId: string | null;
  selectedCanvasNodeId: string;
  selectedEdgeId: string;
  hoveredEdgeTooltip: HoveredEdgeTooltip | null;
  edgeToolbar: EdgeToolbarState | null;
  relationshipTagCatalog: string[];
  shiftSelectedNodes: string[];
  /** Manual canvas sections for the selected graph, in persisted order. */
  sections: GraphCanvasSectionPayload[];
  connectingTarget: string | null;
  canvasContextMenu: { x: number; y: number } | null;
  /** Context menu opened on a specific canvas node (e.g. via right-click), used to pick node color. */
  nodeContextMenu: { x: number; y: number; nodeId: string } | null;
  /** Context menu opened on a specific canvas edge (e.g. via right-click), used to delete the edge. */
  edgeContextMenu: { x: number; y: number; edgeId: string } | null;
  connectingFrom: string | null;
  connectingPointerPos: { x: number; y: number } | null;
  connectingStartPos: { x: number; y: number } | null;
};

export type GraphCanvasOverlayActions = {
  clearEdgeClickTimer: () => void;
  selectEdge: (edgeId: string) => void;
  handleGraphCanvasEdgeClick: (edge: {
    edgeId: string;
    sourceId: string;
    targetId: string;
    context: string;
    relationships: string[];
    x: number;
    y: number;
  }) => void;
  handleGraphCanvasEdgeHover: (edgeId: string, context: string, x: number, y: number) => void;
  clearHoveredEdgeTooltip: (edgeId: string) => void;
  handleGraphCanvasEdgeDoubleClick: (sourceId: string, targetId: string, context: string, edgeId: string) => void;
  setEdgeToolbarState: (state: EdgeToolbarState | null) => void;
  persistEdgeToolbar: (state: EdgeToolbarState) => Promise<void>;
  /** Applies a quick fix for an edge-type violation by swapping the offending relationship tag for the suggested fix tags. */
  quickFixEdge: (edge: {
    sourceId: string;
    targetId: string;
    context: string;
    relationships: string[];
  }, violation: EdgeTypeViolation) => Promise<void>;
  /** Applies the quick fix for every edge-type violation in the current graph at once. */
  fixAllEdgeViolations: () => Promise<void>;
  handleDeleteEdge: (sourceId: string, targetId: string) => Promise<void>;
  onNodeClick: (event: MouseEvent<HTMLDivElement>, nodeId: string) => void;
  onNodeDoubleClick: (event: MouseEvent<HTMLDivElement>, nodeId: string) => void;
  onNodePointerDown: (event: PointerEvent<HTMLDivElement>, nodeId: string) => void;
  onHandlePointerDown: (event: PointerEvent<HTMLDivElement>, nodeId: string) => void;
  onNodeDescriptionSave: (nodeId: string, description: string) => void;
  onNodeTitleSave: (nodeId: string, title: string) => void;
  /** Persists the node body edited inline in the card. */
  onNodeBodySave: (nodeId: string, body: string, baseUpdatedAt?: string) => void;
  /** Opens the node document in the right rail. */
  openNodeInRightRail: (nodeId: string) => void;
  /** Opens the node document in the center full view. */
  openNodeInFullView: (nodeId: string) => void;
  /** Persists a task node's status from the canvas dropdown. */
  onNodeStatusChange: (nodeId: string, status: string) => void;
  onNodeResizePreview: (nodeId: string, width: number, height: number, position?: GraphCanvasPosition) => void;
  onNodeResizeCommit: (nodeId: string, width: number, height: number, position?: GraphCanvasPosition) => void;
  onBringNodeToFront: (nodeId: string) => void;
  onSendNodeToBack: (nodeId: string) => void;
  onMerge: () => void;
  /** Creates a manual section from the current shift-selected nodes. */
  onCreateSection: () => void;
  onRenameSection: (sectionId: string, title: string) => void;
  onDeleteSection: (sectionId: string) => void;
  closeCanvasContextMenu: () => void;
  /** Opens the per-node color picker context menu at screen coordinates for the given node. */
  openNodeContextMenu: (x: number, y: number, nodeId: string) => void;
  closeNodeContextMenu: () => void;
  /** Opens the per-edge context menu (e.g. via right-click) at shell coordinates for the given edge. */
  openEdgeContextMenu: (x: number, y: number, edgeId: string) => void;
  closeEdgeContextMenu: () => void;
  /** Deletes the edge targeted by the open edge context menu via the shared delete path. */
  deleteEdgeFromContextMenu: (edgeId: string) => void;
  /** Sets or clears the per-node color override; null or empty string clears the override. */
  setNodeColor: (nodeId: string, colorId: string | null) => void;
  /** Deletes the canvas node after confirmation. */
  deleteNode: (nodeId: string) => void;
  /** Runs one task of a command node through the backend taskfile engine. */
  runCommandTask: (nodeId: string, taskName: string) => void;
  exportNodePdf: (nodeId: string) => void;
  createGraphDocument: (type: GraphCreateType) => void;
};

export type GraphCanvasOverlayController = {
  state: GraphCanvasOverlayState;
  actions: GraphCanvasOverlayActions;
};