/**
 * Graph-canvas helpers that touch @xyflow/react runtime values (edge marker
 * construction, the custom edge component, edge port geometry). This module is
 * loaded only inside the lazy GraphCanvasSurface chunk; the pure data half
 * lives in `graphCanvasLeaf.tsx` and is re-exported here so existing importers
 * keep working regardless of which half they need (see
 * development/20261004-006-REFACTOR-lazy-graph-canvas).
 */
import { MarkerType, Position, BaseEdge, getSmoothStepPath } from "@xyflow/react";
import type { Edge, EdgeProps, Node } from "@xyflow/react";
import { createContext } from "react";

import type {
  EdgeTypeViolation,
  GraphCanvasEdgePayload,
  GraphCanvasFlowNodeData,
  GraphCanvasPosition,
  GraphCanvasResponse,
} from "../types";
import {
  graphCanvasEdgeViolationSeverity,
  graphCanvasNodeBaseDimensions,
  graphCanvasEdgeVisualState,
  graphCanvasOverlayPosition,
  isEditableGraphCanvasEdge,
} from "./graphCanvasLeaf";
import { applyNodeChanges } from "@xyflow/react";
import type { NodeChange } from "@xyflow/react";
import type { GraphCanvasFlowEdgeData } from "./graphCanvasLeaf";

export {
  applyEdgeTypeFixTags,
  applyEdgeTypeFixTagsAll,
  applyElkHorizontalLayout,
  buildGraphCanvasFlowNodes,
  CANVAS_CIRCLE_NODE_SIZE,
  CANVAS_NODE_H,
  CANVAS_NODE_W,
  countConnectedGraphCanvasEdges,
  edgeTypeFixLabel,
  graphCanvasEdgeViolations,
  graphCanvasEdgeViolationSeverity,
  graphCanvasEdgeVisualState,
  graphCanvasNodeBaseDimensions,
  graphCanvasOverlayPosition,
  graphCanvasPositionMap,
  graphCanvasTypeClassName,
  graphCanvasTypeLabel,
  intersectingGraphCanvasNodeIds,
  isEditableGraphCanvasEdge,
  normalizeGraphCanvasResponse,
  selectedGraphCanvasNode,
  TASK_STATUS_OPTIONS,
} from "./graphCanvasLeaf";
export type { GraphCanvasEdgeVisualState, GraphCanvasFlowEdgeData } from "./graphCanvasLeaf";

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

type PortSpec = { x: number; y: number; position: Position };

function getNodePorts(node: Node<GraphCanvasFlowNodeData>): PortSpec[] {
  const pos = graphCanvasOverlayPosition(node);
  const fallback = graphCanvasNodeBaseDimensions(node.data.shape, node.data.previewKind);
  // Use the node's real size (resized or expanded cards) so edge ports stay on
  // the card border instead of the default node rectangle.
  const width = typeof node.data.width === "number" && node.data.width > 0
    ? node.data.width
    : (typeof node.width === "number" && node.width > 0 ? node.width : fallback.width);
  const height = typeof node.data.height === "number" && node.data.height > 0
    ? node.data.height
    : (typeof node.height === "number" && node.height > 0 ? node.height : fallback.height);
  return [
    { x: pos.x + width / 2, y: pos.y, position: Position.Top },
    { x: pos.x + width, y: pos.y + height / 2, position: Position.Right },
    { x: pos.x + width / 2, y: pos.y + height, position: Position.Bottom },
    { x: pos.x, y: pos.y + height / 2, position: Position.Left },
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
  const sourcePorts = getNodePorts(sourceNode);
  const targetPorts = getNodePorts(targetNode);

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
 * applyNodesPositions applies React Flow node-change events (drags, dimension
 * updates) to the app's position map. Lives in the lazy half because
 * applyNodeChanges is xyflow runtime code; the surface calls it and hands the
 * resulting map back to App via the onApplyNodeChanges callback. The nodes
 * already carry the current positions (they are built from the position map),
 * so applying the changes to them reproduces the previous overlay behavior.
 */
export function applyNodesPositions(
  nodes: Node<GraphCanvasFlowNodeData>[],
  changes: NodeChange<Node<GraphCanvasFlowNodeData>>[],
): Record<string, GraphCanvasPosition> {
  const nextNodes = applyNodeChanges(changes, nodes);
  return Object.fromEntries(nextNodes.map((node) => [node.id, node.position]));
}

/**
 * buildGraphCanvasFlowEdges maps graph payloads to React Flow edges, including
 * the MarkerType marker construction that requires xyflow runtime values.
 */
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
