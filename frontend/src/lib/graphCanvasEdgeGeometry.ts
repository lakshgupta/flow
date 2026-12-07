/**
 * Viewport-independent geometry for the canvas overlay edge layer.
 *
 * Edge paths only depend on the two endpoint nodes, the edge payload, the
 * current selection and edge-type violations — not on the React Flow viewport.
 * The overlay caches one entry per edge so panning and zooming reuse the same
 * `d` strings instead of running port selection and path routing for every edge
 * on every frame.
 */
import { getSmoothStepPath } from "@xyflow/react";
import type { Node } from "@xyflow/react";

import type { CanvasViewRect } from "./canvasCulling";
import {
  graphCanvasEdgeViolationSeverity,
  graphCanvasEdgeViolations,
  graphCanvasEdgeVisualState,
  isEditableGraphCanvasEdge,
  pickBestEdgePorts,
  type GraphCanvasEdgeVisualState,
} from "./graphCanvasUtils";
import type { EdgeTypeViolation, GraphCanvasEdgePayload, GraphCanvasFlowNodeData } from "../types";

export type GraphCanvasEdgeGeometry = {
  id: string;
  edge: GraphCanvasEdgePayload;
  sourceNode: Node<GraphCanvasFlowNodeData>;
  targetNode: Node<GraphCanvasFlowNodeData>;
  /** World-space SVG path data. */
  path: string;
  /** World-space label anchor (converted to screen space when used). */
  labelX: number;
  labelY: number;
  visual: GraphCanvasEdgeVisualState;
  isEditable: boolean;
  /** Violations that drive the quick-fix pill. */
  violations: EdgeTypeViolation[];
  /** Bounding rectangle of both endpoints; used for viewport culling. */
  bounds: CanvasViewRect;
};

export type GraphCanvasEdgeGeometryCacheEntry = {
  edge: GraphCanvasEdgePayload;
  sourceNode: Node<GraphCanvasFlowNodeData>;
  targetNode: Node<GraphCanvasFlowNodeData>;
  selectedCanvasNodeId: string;
  selectedEdgeId: string;
  violationSeverity: GraphCanvasEdgeVisualState["violationSeverity"];
  deletePendingEdgeId: string;
  edgeViolations: EdgeTypeViolation[];
  geometry: GraphCanvasEdgeGeometry;
};

export type GraphCanvasEdgeGeometryInput = {
  edges: GraphCanvasEdgePayload[];
  nodeById: Map<string, Node<GraphCanvasFlowNodeData>>;
  selectedCanvasNodeId: string;
  selectedEdgeId: string;
  edgeViolations: EdgeTypeViolation[];
  /** Edge id currently highlighted as pending delete (context menu open). */
  deletePendingEdgeId: string;
  /** Mutated in place: cache entry per edge id. */
  cache: Map<string, GraphCanvasEdgeGeometryCacheEntry>;
};

function nodeBounds(node: Node<GraphCanvasFlowNodeData>): CanvasViewRect {
  const width = node.measured?.width ?? node.width ?? node.data.width ?? 0;
  const height = node.measured?.height ?? node.height ?? node.data.height ?? 0;
  return {
    left: node.position.x,
    top: node.position.y,
    right: node.position.x + width,
    bottom: node.position.y + height,
  };
}

function edgeBounds(
  sourceNode: Node<GraphCanvasFlowNodeData>,
  targetNode: Node<GraphCanvasFlowNodeData>,
): CanvasViewRect {
  const source = nodeBounds(sourceNode);
  const target = nodeBounds(targetNode);
  return {
    left: Math.min(source.left, target.left),
    top: Math.min(source.top, target.top),
    right: Math.max(source.right, target.right),
    bottom: Math.max(source.bottom, target.bottom),
  };
}

/**
 * resolveGraphCanvasEdgeGeometry returns the geometry for every edge whose
 * endpoints exist, reusing cached entries whose inputs are unchanged. Cache
 * hits keep object identity, so the memoized SVG subtree can bail out of
 * rendering entirely.
 */
export function resolveGraphCanvasEdgeGeometry({
  edges,
  nodeById,
  selectedCanvasNodeId,
  selectedEdgeId,
  edgeViolations,
  deletePendingEdgeId,
  cache,
}: GraphCanvasEdgeGeometryInput): GraphCanvasEdgeGeometry[] {
  const next: GraphCanvasEdgeGeometry[] = [];
  const liveEdgeIDs = new Set<string>();

  for (const edge of edges) {
    liveEdgeIDs.add(edge.id);
    const sourceNode = nodeById.get(edge.source);
    const targetNode = nodeById.get(edge.target);
    if (!sourceNode || !targetNode) {
      continue;
    }

    const severity = graphCanvasEdgeViolationSeverity(edge, edgeViolations);
    const cached = cache.get(edge.id);
    if (
      cached !== undefined &&
      cached.edge === edge &&
      cached.sourceNode === sourceNode &&
      cached.targetNode === targetNode &&
      cached.selectedCanvasNodeId === selectedCanvasNodeId &&
      cached.selectedEdgeId === selectedEdgeId &&
      cached.violationSeverity === severity &&
      cached.deletePendingEdgeId === deletePendingEdgeId &&
      cached.edgeViolations === edgeViolations
    ) {
      next.push(cached.geometry);
      continue;
    }

    const visual = graphCanvasEdgeVisualState(
      edge,
      selectedCanvasNodeId,
      selectedEdgeId,
      severity,
      deletePendingEdgeId !== "" && edge.id === deletePendingEdgeId,
    );
    const ports = pickBestEdgePorts(sourceNode, targetNode);
    const [path, labelX, labelY] = getSmoothStepPath({ ...ports, borderRadius: 8 });
    const geometry: GraphCanvasEdgeGeometry = {
      id: edge.id,
      edge,
      sourceNode,
      targetNode,
      path,
      labelX,
      labelY,
      visual,
      isEditable: isEditableGraphCanvasEdge(edge),
      violations: graphCanvasEdgeViolations(edge, edgeViolations),
      bounds: edgeBounds(sourceNode, targetNode),
    };

    cache.set(edge.id, {
      edge,
      sourceNode,
      targetNode,
      selectedCanvasNodeId,
      selectedEdgeId,
      violationSeverity: severity,
      deletePendingEdgeId,
      edgeViolations,
      geometry,
    });
    next.push(geometry);
  }

  for (const id of cache.keys()) {
    if (!liveEdgeIDs.has(id)) {
      cache.delete(id);
    }
  }

  return next;
}
