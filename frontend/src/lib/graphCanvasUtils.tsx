import { MarkerType, Position, BaseEdge, getSmoothStepPath } from "@xyflow/react";
import type { Edge, EdgeProps, Node } from "@xyflow/react";
import type ELK from "elkjs/lib/elk.bundled.js";
import type { CSSProperties } from "react";
import { createContext } from "react";

import { fileNameFromPath } from "./docUtils";
import { graphDirectoryColorHex, resolveParentGraphDirectoryColor } from "./graphColors";
import type {
  EdgeTypeSeverity,
  EdgeTypeViolation,
  GraphCanvasEdgePayload,
  GraphCanvasFlowNodeData,
  GraphCanvasFlowNodeInput,
  GraphCanvasLayerGuidance,
  GraphCanvasNodePayload,
  GraphCanvasPosition,
  GraphCanvasResponse,
  GraphCanvasResponseWire,
} from "../types";

export type GraphCanvasFlowEdgeData = {
  context: string;
  sourceId: string;
  targetId: string;
  kind: string;
};

export type GraphCanvasEdgeVisualState = {
  isReferenceEdge: boolean;
  hasSelection: boolean;
  isConnected: boolean;
  isSelected: boolean;
  /** Set when the edge is targeted by the open edge context menu (about-to-be-deleted highlight). */
  isDeletePending: boolean;
  isGlowVisible: boolean;
  stroke: string;
  strokeWidth: number;
  glowStrokeWidth: number;
  glowOpacity: number;
  opacity: number;
  strokeDasharray?: string;
  /** Set when the edge maps to an edge-type compatibility violation. */
  violationSeverity: EdgeTypeSeverity | null;
  markerId: "graph-canvas-arrow" | "graph-canvas-arrow-dim" | "graph-canvas-arrow-error" | "graph-canvas-arrow-warn" | null;
};

export type EdgeEditHandler = (sourceId: string, targetId: string, context: string) => void;
export const EdgeEditContext = createContext<EdgeEditHandler>(() => {});

/**
 * ContextEdge renders a smoothstep edge.
 * - Hover: shows a tooltip with the context annotation.
 * - Selected: shows a clickable HTML label via EdgeLabelRenderer to edit context.
 */
export function ContextEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  data,
  selected,
}: EdgeProps<Edge<GraphCanvasFlowEdgeData>>) {
  const [edgePath] = getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });

  return (
    <BaseEdge
      id={id}
      path={edgePath}
      style={{ ...style, cursor: "pointer" }}
      markerEnd={markerEnd}
      interactionWidth={32}
    />
  );
}

export function graphCanvasTypeLabel(value: string): string {
  return value === "command" ? "Cmd" : value.charAt(0).toUpperCase() + value.slice(1);
}

export function graphCanvasStatusLabel(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Canonical task lifecycle statuses, shared by the editor toolbar selects,
 *  the properties panel dropdown, and the canvas node dropdown. */
export const TASK_STATUS_OPTIONS = ["Ready", "Running", "Done", "Success", "Failed", "Interrupted"] as const;

export function graphCanvasTypeClassName(value: string): string {
  if (value === "task" || value === "command") {
    return value;
  }
  return "note";
}

function graphCanvasNodeShape(_value?: string): string {
  return "card";
}

const MIN_CANVAS_NODE_WIDTH = 132;
const MIN_CANVAS_NODE_HEIGHT = 96;

function normalizeCanvasNodeDimension(value: number | undefined, fallback: number, minimum: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }

  return Math.max(minimum, Math.round(value));
}

function graphCanvasNodeDimensions(shape?: string, previewKind?: string, width?: number, height?: number): { width: number; height: number } {
  let fallback: { width: number; height: number };

  if (previewKind === "image" || previewKind === "pdf" || previewKind === "file") {
    fallback = { width: CANVAS_NODE_W, height: CANVAS_NODE_PREVIEW_H };
  } else {
    fallback = { width: CANVAS_NODE_W, height: CANVAS_NODE_H };
  }

  return {
    width: normalizeCanvasNodeDimension(width, fallback.width, MIN_CANVAS_NODE_WIDTH),
    height: normalizeCanvasNodeDimension(height, fallback.height, MIN_CANVAS_NODE_HEIGHT),
  };
}

export function renderGraphCanvasNodeLabel(data: GraphCanvasFlowNodeInput): React.ReactNode {
  const graphColor = graphDirectoryColorHex(data.graphColor);
  return (
    <article
      className={[
        "graph-canvas-node",
        `graph-canvas-node-${graphCanvasTypeClassName(data.type)}`,
        graphColor ? "graph-canvas-node-tinted" : "",
        data.isCanvasSelected ? "graph-canvas-node-selected" : "",
        data.isPanelDocument ? "graph-canvas-node-panel" : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      style={graphColor ? { "--graph-node-color": graphColor } as CSSProperties : undefined}
    >
      <div className="graph-canvas-node-topline">
        <span className="graph-canvas-node-badge">{graphCanvasTypeLabel(data.type)}</span>
        {data.type === "task" && data.status ? (
          <span className={`graph-canvas-node-status graph-canvas-node-status-${data.status.toLowerCase()}`}>
            {graphCanvasStatusLabel(data.status)}
          </span>
        ) : null}
        <span className="graph-canvas-node-graph">{data.graph}</span>
      </div>
      <strong className="graph-canvas-node-title">{data.title}</strong>
      {data.description !== "" ? <p className="graph-canvas-node-description">{data.description}</p> : null}
    </article>
  );
}

/**
 * Per-node build cache for buildGraphCanvasFlowNodes.
 *
 * Node drags fire a position update per pointermove frame, and node selection
 * swaps on every click. Both call sites rebuild the full node list; without a
 * cache that re-creates every node object, every data payload and every ghost
 * label element each frame, so the entire overlay re-renders even though only
 * one node changed. Keyed by the payload item object (a WeakMap entry dies with
 * the payload that produced it, so stale canvases cannot leak): payloads arrive
 * as fresh objects from each fetch, so payload identity is the cache key.
 */
const nodeBuildCache = new WeakMap<
  object,
  { node: Node<GraphCanvasFlowNodeData>; colors: Record<string, string> }
>();

/**
 * buildGraphCanvasFlowNode assembles one React Flow node for the canvas.
 * Exported for tests; callers should go through buildGraphCanvasFlowNodes.
 */
export function buildGraphCanvasFlowNode(
  item: GraphCanvasNodePayload,
  position: GraphCanvasPosition | undefined,
  selectedCanvasNodeId: string,
  selectedDocumentId: string,
  graphDirectoryColorsByPath: Record<string, string>,
): Node<GraphCanvasFlowNodeData> {
  const shape = graphCanvasNodeShape(item.shape);
  const baseDimensions = graphCanvasNodeDimensions(shape, item.previewKind);
  const dimensions = graphCanvasNodeDimensions(shape, item.previewKind, item.width, item.height);
  const isExpanded = dimensions.width > baseDimensions.width || dimensions.height > baseDimensions.height;
  // Per-node color overrides the inherited graph directory color when set.
  const inheritedColor = resolveParentGraphDirectoryColor(item.graph, graphDirectoryColorsByPath);
  const graphColor = item.nodeColor || inheritedColor;
  const data: GraphCanvasFlowNodeData = {
      label: renderGraphCanvasNodeLabel({
        id: item.id,
        type: item.type,
        shape,
        title: item.title,
        description: item.description,
        graph: item.graph,
        graphColor,
        previewKind: item.previewKind,
        previewURL: item.previewURL,
        previewName: item.previewName,
        previewAssetCount: item.previewAssetCount,
        featureSlug: item.featureSlug,
        fileName: fileNameFromPath(item.path),
        status: item.status,
        positionPersisted: item.positionPersisted,
        isCanvasSelected: item.id === selectedCanvasNodeId,
        isExpanded,
        isPanelDocument: item.id === selectedDocumentId,
        width: dimensions.width,
        height: dimensions.height,
        baseHeight: baseDimensions.height,
        zIndex: 0,
      }),
      id: item.id,
      type: item.type,
      shape,
      title: item.title,
      description: item.description,
      graph: item.graph,
      graphColor,
      nodeColor: item.nodeColor,
      previewKind: item.previewKind,
      previewURL: item.previewURL,
      previewName: item.previewName,
      previewAssetCount: item.previewAssetCount,
      featureSlug: item.featureSlug,
      fileName: fileNameFromPath(item.path),
      status: item.status,
      positionPersisted: item.positionPersisted,
      width: dimensions.width,
      height: dimensions.height,
      baseHeight: baseDimensions.height,
      zIndex: item.zIndex ?? 0,
      isExpanded,
      isCanvasSelected: item.id === selectedCanvasNodeId,
      isPanelDocument: item.id === selectedDocumentId,
    };

    return {
      ...dimensions,
      id: item.id,
      position: position ?? item.position,
      data,
      className: "graph-canvas-ghost-node",
      width: dimensions.width,
      height: dimensions.height,
      style: {
        zIndex: item.zIndex ?? 0,
        width: `${dimensions.width}px`,
        height: `${dimensions.height}px`,
        padding: 0,
        border: "none",
        borderRadius: 0,
        background: "transparent",
        boxShadow: "none",
        opacity: 0,
        pointerEvents: "none",
      },
      draggable: false,
      connectable: false,
      selectable: false,
    };
}

export function buildGraphCanvasFlowNodes(
  graphCanvasData: GraphCanvasResponse | null,
  graphCanvasPositions: Record<string, GraphCanvasPosition>,
  selectedCanvasNodeId: string,
  selectedDocumentId: string,
  graphDirectoryColorsByPath: Record<string, string>,
): Node<GraphCanvasFlowNodeData>[] {
  if (graphCanvasData === null) {
    return [];
  }

  return graphCanvasData.nodes.map((item) => {
    // The position the node should carry this build: the user/layout position
    // map wins over the payload's own position.
    const effectivePosition = graphCanvasPositions[item.id] ?? item.position;
    const cached = nodeBuildCache.get(item);
    // Identity-stable reuse: while a drag updates one node's position per frame
    // (fresh position object) every other node's effective position keeps its
    // object identity, so exactly the dragged node is rebuilt and re-rendered.
    // Selection membership, layout mode, and the colors map participate via
    // guards so clicks/recolors never render stale state.
    if (
      cached !== undefined &&
      cached.colors === graphDirectoryColorsByPath &&
      cached.node.position === effectivePosition &&
      cached.node.data.isCanvasSelected === (item.id === selectedCanvasNodeId) &&
      cached.node.data.isPanelDocument === (item.id === selectedDocumentId)
    ) {
      return cached.node;
    }
    const node = buildGraphCanvasFlowNode(item, graphCanvasPositions[item.id], selectedCanvasNodeId, selectedDocumentId, graphDirectoryColorsByPath);
    nodeBuildCache.set(item, { node, colors: graphDirectoryColorsByPath });
    return node;
  });
}

export function isEditableGraphCanvasEdge(edge: Pick<GraphCanvasEdgePayload, "kind">): boolean {
  return edge.kind === "link";
}

function normalizeEdgeRelationship(value: string): string {
  return value.trim().toLowerCase().replace(/_/g, "-");
}

/**
 * graphCanvasEdgeViolations returns every edge-type compatibility violation that
 * matches the edge (source/target + normalized relationship tag).
 */
export function graphCanvasEdgeViolations(
  edge: Pick<GraphCanvasEdgePayload, "source" | "target" | "relationships">,
  violations: EdgeTypeViolation[] | null | undefined,
): EdgeTypeViolation[] {
  if (violations === null || violations === undefined || violations.length === 0) {
    return [];
  }

  const edgeRelationshipTags = new Set((edge.relationships ?? []).map(normalizeEdgeRelationship));
  return violations.filter(
    (violation) =>
      violation.fromID === edge.source &&
      violation.toID === edge.target &&
      edgeRelationshipTags.has(normalizeEdgeRelationship(violation.relationship)),
  );
}

/**
 * graphCanvasEdgeViolationSeverity maps an edge to the most severe edge-type
 * compatibility violation that matches it (source/target + relationship tag).
 * Returns null when the edge is not implicated by any violation.
 */
export function graphCanvasEdgeViolationSeverity(
  edge: Pick<GraphCanvasEdgePayload, "source" | "target" | "relationships">,
  violations: EdgeTypeViolation[] | null | undefined,
): EdgeTypeSeverity | null {
  const matched = graphCanvasEdgeViolations(edge, violations);
  if (matched.some((violation) => violation.severity === "error")) {
    return "error";
  }
  if (matched.length > 0) {
    return "warning";
  }
  return null;
}

/**
 * edgeTypeFixLabel returns the human-readable replacement for a violation's
 * offending relationship tag (empty string means "remove the tag").
 */
export function edgeTypeFixLabel(violation: EdgeTypeViolation): string {
  return (violation.fixTags ?? []).join(" / ");
}

/**
 * applyEdgeTypeFixTags computes the relationships list after applying a
 * violation's quick fix: the offending tag is removed (case- and
 * separator-insensitive) and the violation's fixTags are added when not already
 * present.
 */
export function applyEdgeTypeFixTags(relationships: string[], violation: EdgeTypeViolation): string[] {
  const offending = normalizeEdgeRelationship(violation.relationship);
  const next = relationships.filter((tag) => normalizeEdgeRelationship(tag) !== offending);

  for (const fixTag of violation.fixTags ?? []) {
    if (!next.some((tag) => normalizeEdgeRelationship(tag) === normalizeEdgeRelationship(fixTag))) {
      next.push(fixTag);
    }
  }

  return next;
}

/**
 * applyEdgeTypeFixTagsAll applies a sequence of violation quick fixes to a
 * relationships list. Used by "fix all violations" when multiple violations
 * target the same edge.
 */
export function applyEdgeTypeFixTagsAll(relationships: string[], violations: EdgeTypeViolation[]): string[] {
  let next = relationships;
  for (const violation of violations) {
    next = applyEdgeTypeFixTags(next, violation);
  }
  return next;
}

export function graphCanvasEdgeVisualState(
  edge: GraphCanvasEdgePayload,
  selectedCanvasNodeId: string,
  selectedEdgeId = "",
  violationSeverity: EdgeTypeSeverity | null = null,
  isDeletePending = false,
): GraphCanvasEdgeVisualState {
  const isReferenceEdge = !isEditableGraphCanvasEdge(edge);
  const hasSelection = selectedCanvasNodeId !== "";
  const isConnected = selectedCanvasNodeId !== "" &&
    (edge.source === selectedCanvasNodeId || edge.target === selectedCanvasNodeId);
  const isSelected = selectedEdgeId !== "" && edge.id === selectedEdgeId;
  const stroke = isReferenceEdge
    ? hasSelection
      ? isConnected
        ? "var(--graph-reference-edge)"
        : "var(--graph-reference-edge-dim)"
      : "var(--graph-reference-edge)"
    : hasSelection
      ? isConnected
        ? "var(--graph-edge)"
        : "var(--graph-edge-dim)"
      : "var(--graph-edge)";

  // Edge-type violations take precedence over the default stroke and force a
  // dashed stroke: errors are red, warnings are amber.
  const violationStroke = violationSeverity === "error"
    ? "var(--destructive)"
    : violationSeverity === "warning"
      ? "var(--warn)"
      : null;
  // The pending-delete highlight outranks node-connection dimming and violation
  // coloring: the user is about to delete this exact edge, so make it obvious.
  const effectiveStroke = isDeletePending
    ? "var(--destructive)"
    : (violationStroke ?? stroke);
  const markerId = isDeletePending
    ? "graph-canvas-arrow-error"
    : violationSeverity === "error"
      ? "graph-canvas-arrow-error"
      : violationSeverity === "warning"
        ? "graph-canvas-arrow-warn"
        : isReferenceEdge ? null : (isConnected || !hasSelection) ? "graph-canvas-arrow" : "graph-canvas-arrow-dim";

  return {
    isReferenceEdge,
    hasSelection,
    isConnected,
    isSelected,
    isDeletePending,
    isGlowVisible: isDeletePending || (hasSelection && isConnected),
    stroke: effectiveStroke,
    strokeWidth: isDeletePending ? 3.5 : isSelected ? 3.5 : hasSelection ? (isConnected ? 2.7 : 1.7) : 2.1,
    glowStrokeWidth: isDeletePending ? 11 : isSelected ? 11 : hasSelection ? (isConnected ? 9 : 0) : 0,
    glowOpacity: isDeletePending ? 0.45 : isSelected ? 0.45 : hasSelection ? (isConnected ? 0.36 : 0) : 0,
    opacity: isDeletePending ? 1 : hasSelection ? (isConnected ? 1 : 0.56) : 0.92,
    strokeDasharray: violationStroke !== null ? "8 4" : (isReferenceEdge ? "6 4" : undefined),
    violationSeverity,
    markerId,
  };
}

export function buildGraphCanvasFlowEdges(
  graphCanvasData: GraphCanvasResponse | null,
  selectedCanvasNodeId: string,
  violations: EdgeTypeViolation[] | null | undefined = null,
  deletePendingEdgeId = "",
): Edge<GraphCanvasFlowEdgeData>[] {
  if (graphCanvasData === null) {
    return [];
  }

  return graphCanvasData.edges.map((edge: GraphCanvasEdgePayload) => {
    const violationSeverity = graphCanvasEdgeViolationSeverity(edge, violations);
    const visual = graphCanvasEdgeVisualState(edge, selectedCanvasNodeId, "", violationSeverity, edge.id === deletePendingEdgeId);
    const isLinkEdge = isEditableGraphCanvasEdge(edge);

    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      type: isLinkEdge ? "contextEdge" : "smoothstep",
      selectable: isLinkEdge,
      animated: false,
      data: isLinkEdge
        ? { context: edge.context ?? "", sourceId: edge.source, targetId: edge.target, kind: edge.kind }
        : undefined,
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 18,
        height: 18,
        color: visual.stroke,
      },
      style: {
        stroke: visual.stroke,
        strokeWidth: visual.strokeWidth,
        opacity: visual.opacity,
        strokeDasharray: visual.strokeDasharray,
      },
    };
  });
}

export function selectedGraphCanvasNode(
  graphCanvasData: GraphCanvasResponse | null,
  selectedCanvasNodeId: string,
): GraphCanvasNodePayload | null {
  if (graphCanvasData === null || selectedCanvasNodeId === "") {
    return null;
  }
  return graphCanvasData.nodes.find((node) => node.id === selectedCanvasNodeId) ?? null;
}

export function countConnectedGraphCanvasEdges(
  graphCanvasData: GraphCanvasResponse | null,
  selectedCanvasNodeId: string,
): number {
  if (graphCanvasData === null || selectedCanvasNodeId === "") {
    return 0;
  }
  return graphCanvasData.edges.filter(
    (edge) => edge.source === selectedCanvasNodeId || edge.target === selectedCanvasNodeId,
  ).length;
}

export function graphCanvasPositionMap(
  graphCanvasData: GraphCanvasResponse | null,
): Record<string, GraphCanvasPosition> {
  if (graphCanvasData === null) {
    return {};
  }
  return Object.fromEntries(graphCanvasData.nodes.map((node) => [node.id, node.position]));
}

let elkInstancePromise: Promise<InstanceType<typeof ELK>> | null = null;

function getElkInstance(): Promise<InstanceType<typeof ELK>> {
  elkInstancePromise ??= import("elkjs/lib/elk.bundled.js").then(({ default: ELKConstructor }) => new ELKConstructor());
  return elkInstancePromise;
}

export async function applyElkHorizontalLayout(
  nodes: GraphCanvasNodePayload[],
  edges: GraphCanvasEdgePayload[],
): Promise<Record<string, GraphCanvasPosition>> {
  if (nodes.length === 0) {
    return {};
  }

  const elk = await getElkInstance();
  const layout = await elk.layout({
    id: "graph-canvas",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.spacing.nodeNode": "96",
      "elk.layered.spacing.nodeNodeBetweenLayers": "180",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
    },
    children: nodes.map((node) => {
      const dimensions = graphCanvasNodeDimensions(node.shape, node.previewKind, node.width, node.height);
      return {
        id: node.id,
        width: dimensions.width,
        height: dimensions.height,
      };
    }),
    edges: edges.map((edge) => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    })),
  });

  const positioned = layout.children ?? [];
  return Object.fromEntries(
    positioned
      .filter((node): node is { id: string; x: number; y: number; width: number; height: number } =>
        typeof node.id === "string" && typeof node.x === "number" && typeof node.y === "number",
      )
      .map((node) => [node.id, { x: Math.round(node.x), y: Math.round(node.y) }]),
  );
}

// NODE_W / NODE_H are the exact rendered dimensions of a canvas node card set in buildGraphCanvasFlowNodes.
export const CANVAS_NODE_W = 288;
export const CANVAS_NODE_H = 130;
export const CANVAS_NODE_PREVIEW_H = 232;
// NODE_W used by the force-layout collision radius (slightly wider for padding).
const NODE_W = 290;
const NODE_H = CANVAS_NODE_PREVIEW_H;
const COLLIDE_R = Math.sqrt(NODE_W * NODE_W + NODE_H * NODE_H) / 2 + 28;

type PortSpec = { x: number; y: number; position: Position };

function getNodePortsForShape(pos: GraphCanvasPosition, shape?: string, previewKind?: string): PortSpec[] {
  const dimensions = graphCanvasNodeDimensions(shape, previewKind);
  return [
    { x: pos.x + dimensions.width / 2, y: pos.y, position: Position.Top },
    { x: pos.x + dimensions.width, y: pos.y + dimensions.height / 2, position: Position.Right },
    { x: pos.x + dimensions.width / 2, y: pos.y + dimensions.height, position: Position.Bottom },
    { x: pos.x, y: pos.y + dimensions.height / 2, position: Position.Left },
  ];
}

/**
 * pickBestEdgePorts returns the source and target port that minimise the
 * straight-line distance between the two nodes, so that edges automatically
 * re-route to the closest pair of connection points as nodes are dragged.
 */
export function pickBestEdgePorts(
  sourceNode: Node<GraphCanvasFlowNodeData>,
  targetNode: Node<GraphCanvasFlowNodeData>,
): { sourceX: number; sourceY: number; sourcePosition: Position; targetX: number; targetY: number; targetPosition: Position } {
  const sourcePorts = getNodePortsForShape(graphCanvasOverlayPosition(sourceNode), sourceNode.data.shape, sourceNode.data.previewKind);
  const targetPorts = getNodePortsForShape(graphCanvasOverlayPosition(targetNode), targetNode.data.shape, targetNode.data.previewKind);

  let bestDistSq = Infinity;
  let bestSrc = sourcePorts[2]; // default: bottom
  let bestTgt = targetPorts[0]; // default: top

  for (const s of sourcePorts) {
    for (const t of targetPorts) {
      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        bestSrc = s;
        bestTgt = t;
      }
    }
  }

  return {
    sourceX: bestSrc.x,
    sourceY: bestSrc.y,
    sourcePosition: bestSrc.position,
    targetX: bestTgt.x,
    targetY: bestTgt.y,
    targetPosition: bestTgt.position,
  };
}

/**
 * applyForceLayout runs a simple spring-embedder force simulation to produce
 * a force-directed layout.  Nodes with `positionPersisted === true` are treated
 * as pinned (their position does not change).  Returns a position map keyed by
 * node id.
 */
export function applyForceLayout(
  nodes: GraphCanvasNodePayload[],
  edges: GraphCanvasEdgePayload[],
): Record<string, GraphCanvasPosition> {
  if (nodes.length === 0) return {};

  // Simulation parameters
  const REPEL = 120_000;
  const SPRING_LEN = 420;
  const SPRING_K = 0.05;
  const GRAVITY = 0.015;
  const DAMPING = 0.72;
  const STEPS = 320;
  const CX = 680;
  const CY = 440;

  type SN = { id: string; x: number; y: number; vx: number; vy: number; pinned: boolean };

  const sn: SN[] = nodes.map((n) => ({
    id: n.id,
    x: n.position.x,
    y: n.position.y,
    vx: (Math.random() - 0.5) * 4,
    vy: (Math.random() - 0.5) * 4,
    pinned: n.positionPersisted,
  }));

  const idx = new Map(sn.map((n, i) => [n.id, i]));

  for (let step = 0; step < STEPS; step++) {
    const alpha = Math.max(0.01, 1 - step / (STEPS * 0.85));

    // Repulsion between every pair of nodes
    for (let i = 0; i < sn.length; i++) {
      for (let j = i + 1; j < sn.length; j++) {
        const a = sn[i], b = sn[j];
        const dx = b.x - a.x || 0.1;
        const dy = b.y - a.y || 0.1;
        const d2 = dx * dx + dy * dy;
        const d = Math.sqrt(d2);
        const f = (REPEL / d2) * alpha;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        if (!a.pinned) { a.vx -= fx; a.vy -= fy; }
        if (!b.pinned) { b.vx += fx; b.vy += fy; }
      }
    }

    // Spring attraction along edges
    for (const e of edges) {
      const si = idx.get(e.source);
      const ti = idx.get(e.target);
      if (si === undefined || ti === undefined) continue;
      const a = sn[si], b = sn[ti];
      const dx = b.x - a.x || 0.1;
      const dy = b.y - a.y || 0.1;
      const d = Math.sqrt(dx * dx + dy * dy);
      const f = ((d - SPRING_LEN) * SPRING_K) * alpha;
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      if (!a.pinned) { a.vx += fx; a.vy += fy; }
      if (!b.pinned) { b.vx -= fx; b.vy -= fy; }
    }

    // Weak gravity toward canvas centre
    for (const n of sn) {
      if (n.pinned) continue;
      n.vx += (CX - n.x) * GRAVITY * alpha;
      n.vy += (CY - n.y) * GRAVITY * alpha;
    }

    // Overlap separation (collision)
    for (let i = 0; i < sn.length; i++) {
      for (let j = i + 1; j < sn.length; j++) {
        const a = sn[i], b = sn[j];
        const dx = b.x - a.x || 0.1;
        const dy = b.y - a.y || 0.1;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < COLLIDE_R * 2) {
          const push = (COLLIDE_R * 2 - d) / 2 + 1;
          const px = (dx / d) * push;
          const py = (dy / d) * push;
          if (!a.pinned) { a.x -= px; a.y -= py; }
          if (!b.pinned) { b.x += px; b.y += py; }
        }
      }
    }

    // Integrate
    for (const n of sn) {
      if (n.pinned) continue;
      n.vx *= DAMPING;
      n.vy *= DAMPING;
      n.x += n.vx;
      n.y += n.vy;
    }
  }

  return Object.fromEntries(sn.map((n) => [n.id, { x: Math.round(n.x), y: Math.round(n.y) }]));
}

export function applyGraphCanvasLayerGuidance(
  position: GraphCanvasPosition,
  layerGuidance: GraphCanvasLayerGuidance | null,
): GraphCanvasPosition {
  if (layerGuidance === null || layerGuidance.guides.length === 0) {
    return position;
  }

  let snappedX = position.x;
  let shortestDistance = Number.POSITIVE_INFINITY;
  for (const guide of layerGuidance.guides) {
    const distance = Math.abs(position.x - guide.x);
    if (distance <= layerGuidance.magneticThresholdPx && distance < shortestDistance) {
      shortestDistance = distance;
      snappedX = guide.x;
    }
  }

  return shortestDistance === Number.POSITIVE_INFINITY ? position : { x: snappedX, y: position.y };
}

export function normalizeGraphCanvasResponse(response: GraphCanvasResponseWire): GraphCanvasResponse {
  return {
    selectedGraph: response.selectedGraph ?? "",
    availableGraphs: response.availableGraphs ?? [],
    layerGuidance: {
      magneticThresholdPx: response.layerGuidance?.magneticThresholdPx ?? 18,
      guides: response.layerGuidance?.guides ?? [],
    },
    nodes: response.nodes ?? [],
    edges: response.edges ?? [],
    viewport: response.viewport ?? null,
  };
}

export function graphCanvasOverlayPosition(node: Node<GraphCanvasFlowNodeData>): GraphCanvasPosition {
  return { x: node.position.x, y: node.position.y };
}

export function intersectingGraphCanvasNodeIds(
  nodes: Node<GraphCanvasFlowNodeData>[],
  documentId: string,
  position: GraphCanvasPosition,
): string[] {
  const candidateNode = nodes.find((node) => node.id === documentId);
  if (candidateNode === undefined) {
    return [];
  }

  const left = position.x;
  const top = position.y;
  const right = left + (candidateNode.width ?? 0);
  const bottom = top + (candidateNode.height ?? 0);

  return nodes
    .filter((node) => {
      if (node.id === documentId) {
        return false;
      }

      const candidateLeft = node.position.x;
      const candidateTop = node.position.y;
      const candidateRight = candidateLeft + (node.width ?? 0);
      const candidateBottom = candidateTop + (node.height ?? 0);

      return left < candidateRight
        && right > candidateLeft
        && top < candidateBottom
        && bottom > candidateTop;
    })
    .map((node) => node.id);
}
