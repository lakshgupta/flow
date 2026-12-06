import { getSmoothStepPath } from "@xyflow/react";
import { useMemo, type MouseEvent as ReactMouseEvent, type RefObject } from "react";

import {
  edgeTypeFixLabel,
  graphCanvasEdgeViolationSeverity,
  graphCanvasEdgeViolations,
  graphCanvasEdgeVisualState,
  isEditableGraphCanvasEdge,
  pickBestEdgePorts,
} from "../lib/graphCanvasUtils";
import type { GraphCanvasEdgePayload } from "../types";
import type { GraphCanvasOverlayController } from "./graphCanvasOverlayController";

export interface GraphCanvasOverlayEdgesProps {
  controller: GraphCanvasOverlayController;
  /** Optional pre-filtered edges (e.g. dependency links only). */
  edges?: GraphCanvasEdgePayload[];
  /** Canvas shell ref; context-menu coordinates are converted to shell-relative space when available. */
  graphCanvasShellRef?: RefObject<HTMLDivElement | null>;
}

export function GraphCanvasOverlayEdges({
  controller,
  graphCanvasShellRef,
  edges: edgesOverride,
}: GraphCanvasOverlayEdgesProps) {
  const {
    edgeViolations,
    graphCanvasNodes,
    rfViewport,
    selectedCanvasNodeId,
    selectedEdgeId,
    edgeContextMenu,
    hoveredEdgeTooltip,
  } = controller.state;
  const edges = edgesOverride ?? controller.state.edges;
  // Build the node lookup once per render; the previous per-edge `.find()`
  // scans made edge painting O(E × N) on every viewport frame.
  const nodeById = useMemo(
    () => new Map(graphCanvasNodes.map((node) => [node.id, node])),
    [graphCanvasNodes],
  );
  const {
    clearEdgeClickTimer,
    selectEdge,
    handleGraphCanvasEdgeClick,
    handleGraphCanvasEdgeHover,
    clearHoveredEdgeTooltip,
    handleGraphCanvasEdgeDoubleClick,
    openEdgeContextMenu,
    quickFixEdge,
  } = controller.actions;

  return (
    <>
      {edges.length > 0 && (
        <svg
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            overflow: "visible",
            pointerEvents: "none",
          }}
        >
          <defs>
            <marker id="graph-canvas-arrow" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M 0 0 L 10 3.5 L 0 7 Z" fill="var(--graph-edge)" />
            </marker>
            <marker id="graph-canvas-arrow-dim" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M 0 0 L 10 3.5 L 0 7 Z" fill="var(--graph-edge-dim)" />
            </marker>
            <marker id="graph-canvas-arrow-error" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M 0 0 L 10 3.5 L 0 7 Z" fill="var(--destructive)" />
            </marker>
            <marker id="graph-canvas-arrow-warn" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M 0 0 L 10 3.5 L 0 7 Z" fill="var(--warn)" />
            </marker>
            <filter id="graph-canvas-edge-glow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="2.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <g transform={`translate(${rfViewport.x} ${rfViewport.y}) scale(${rfViewport.zoom})`}>
            {edges.map((edge) => {
              const sourceNode = nodeById.get(edge.source);
              const targetNode = nodeById.get(edge.target);
              if (!sourceNode || !targetNode) return null;

              const visual = graphCanvasEdgeVisualState(
                edge,
                selectedCanvasNodeId,
                selectedEdgeId,
                graphCanvasEdgeViolationSeverity(edge, edgeViolations),
                edgeContextMenu !== null && edgeContextMenu.edgeId === edge.id,
              );
              const isEditableEdge = isEditableGraphCanvasEdge(edge);
              const ports = pickBestEdgePorts(sourceNode, targetNode);
              const [edgePath, labelX, labelY] = getSmoothStepPath({ ...ports, borderRadius: 8 });

              return (
                <g key={edge.id}>
                  {visual.isGlowVisible && (
                    <path
                      d={edgePath}
                      stroke={visual.stroke}
                      strokeWidth={visual.glowStrokeWidth}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                      opacity={visual.glowOpacity}
                      filter="url(#graph-canvas-edge-glow)"
                      pointerEvents="none"
                    />
                  )}
                  <path
                    d={edgePath}
                    stroke="transparent"
                    strokeWidth={20}
                    strokeOpacity={0}
                    fill="none"
                    pointerEvents="stroke"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!isEditableEdge) {
                        clearEdgeClickTimer();
                        selectEdge(edge.id);
                        return;
                      }
                      handleGraphCanvasEdgeClick({
                        edgeId: edge.id,
                        sourceId: edge.source,
                        targetId: edge.target,
                        context: edge.context ?? "",
                        relationships: edge.relationships ?? [],
                        x: labelX * rfViewport.zoom + rfViewport.x,
                        y: labelY * rfViewport.zoom + rfViewport.y,
                      });
                    }}
                    onMouseEnter={() => {
                      handleGraphCanvasEdgeHover(
                        edge.id,
                        edge.context ?? "",
                        labelX * rfViewport.zoom + rfViewport.x,
                        labelY * rfViewport.zoom + rfViewport.y,
                      );
                    }}
                    onMouseLeave={() => {
                      clearHoveredEdgeTooltip(edge.id);
                    }}
                    onDoubleClick={(event) => {
                      if (!isEditableEdge) {
                        return;
                      }
                      event.stopPropagation();
                      handleGraphCanvasEdgeDoubleClick(edge.source, edge.target, edge.context ?? "", edge.id);
                    }}
                    onContextMenu={(event: ReactMouseEvent<SVGPathElement>) => {
                      if (!isEditableEdge) {
                        return;
                      }
                      event.preventDefault();
                      event.stopPropagation();
                      // The menu is absolutely positioned inside the canvas
                      // shell, so convert viewport coordinates to shell space
                      // (same as the node context menu).
                      const shell = graphCanvasShellRef?.current ?? null;
                      if (shell !== null) {
                        const rect = shell.getBoundingClientRect();
                        openEdgeContextMenu(event.clientX - rect.left, event.clientY - rect.top, edge.id);
                      } else {
                        openEdgeContextMenu(event.clientX, event.clientY, edge.id);
                      }
                    }}
                  />
                  <path
                    d={edgePath}
                    stroke={visual.stroke}
                    strokeWidth={visual.strokeWidth}
                    fill="none"
                    opacity={visual.opacity}
                    markerEnd={visual.markerId === null ? undefined : `url(#${visual.markerId})`}
                    strokeDasharray={visual.strokeDasharray}
                    pointerEvents="none"
                  >
                    {edge.context ? <title>{edge.context}</title> : null}
                  </path>
                </g>
              );
            })}
          </g>
        </svg>
      )}
      {edges.map((edge) => {
        const matchedViolations = graphCanvasEdgeViolations(edge, edgeViolations);
        if (matchedViolations.length === 0 || !isEditableGraphCanvasEdge(edge)) {
          return null;
        }

        const sourceNode = nodeById.get(edge.source);
        const targetNode = nodeById.get(edge.target);
        if (!sourceNode || !targetNode) {
          return null;
        }

        const primary = matchedViolations.find((violation) => violation.severity === "error") ?? matchedViolations[0];
        const ports = pickBestEdgePorts(sourceNode, targetNode);
        const [, labelX, labelY] = getSmoothStepPath({ ...ports, borderRadius: 8 });
        const fixLabel = edgeTypeFixLabel(primary);

        return (
          <button
            key={`quickfix:${edge.id}`}
            type="button"
            className={[
              "graph-canvas-quickfix",
              primary.severity === "error" ? "graph-canvas-quickfix-error" : "graph-canvas-quickfix-warn",
            ].join(" ")}
            style={{
              left: labelX * rfViewport.zoom + rfViewport.x,
              top: labelY * rfViewport.zoom + rfViewport.y,
            }}
            title={primary.message}
            aria-label={`Quick fix: ${primary.message}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              void quickFixEdge(
                {
                  sourceId: edge.source,
                  targetId: edge.target,
                  context: edge.context ?? "",
                  relationships: edge.relationships ?? [],
                },
                primary,
              );
            }}
          >
            {fixLabel === "" ? "Remove tag" : `→ ${fixLabel}`}
          </button>
        );
      })}
      {hoveredEdgeTooltip !== null && (
        <div
          className="graph-edge-hover-tooltip"
          style={{
            left: hoveredEdgeTooltip.x,
            top: hoveredEdgeTooltip.y,
            transform: "translate(-50%, calc(-100% - 10px))",
          }}
        >
          {hoveredEdgeTooltip.context}
        </div>
      )}
    </>
  );
}
