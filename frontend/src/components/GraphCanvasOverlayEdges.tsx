import { memo, useMemo, useRef, type MouseEvent as ReactMouseEvent, type RefObject } from "react";

import {
  CANVAS_EDGE_CULL_OVERSCAN_PX,
  canvasViewportWorldRect,
  cullGraphCanvasEdgeGeometry,
  quantizedCanvasCullKey,
} from "../lib/canvasCulling";
import { edgeTypeFixLabel } from "../lib/graphCanvasUtils";
import {
  resolveGraphCanvasEdgeGeometry,
  type GraphCanvasEdgeGeometry,
  type GraphCanvasEdgeGeometryCacheEntry,
} from "../lib/graphCanvasEdgeGeometry";
import { useCanvasShellSize } from "../hooks/useCanvasShellSize";
import type { GraphCanvasEdgePayload } from "../types";
import type { GraphCanvasOverlayActions, GraphCanvasOverlayController } from "./graphCanvasOverlayController";

export interface GraphCanvasOverlayEdgesProps {
  controller: GraphCanvasOverlayController;
  /** Optional pre-filtered edges (e.g. dependency links only). */
  edges?: GraphCanvasEdgePayload[];
  /** Canvas shell ref; context-menu coordinates are converted to shell-relative space when available. */
  graphCanvasShellRef?: RefObject<HTMLDivElement | null>;
}

/** Live handlers + viewport for the memoized edge subtree. */
type EdgeHandlers = {
  viewport: { x: number; y: number; zoom: number };
  shellRef: RefObject<HTMLDivElement | null> | undefined;
  actions: Pick<
    GraphCanvasOverlayActions,
    | "clearEdgeClickTimer"
    | "selectEdge"
    | "handleGraphCanvasEdgeClick"
    | "handleGraphCanvasEdgeHover"
    | "clearHoveredEdgeTooltip"
    | "handleGraphCanvasEdgeDoubleClick"
    | "openEdgeContextMenu"
  >;
};

type EdgeHandlersRef = { current: EdgeHandlers };

/**
 * EdgePaths renders the memoized SVG edge subtree. It never reads the viewport
 * during render: click/hover coordinates are resolved from the live handlers
 * ref when an event fires. That lets pan and zoom skip this whole subtree and
 * only update the parent <g> transform.
 */
const EdgePaths = memo(function EdgePaths({
  geometry,
  handlersRef,
}: {
  geometry: GraphCanvasEdgeGeometry[];
  handlersRef: EdgeHandlersRef;
}) {
  return (
    <>
      {geometry.map((item) => {
        const { edge, visual, isEditable } = item;
        const labelPosition = () => {
          const viewport = handlersRef.current.viewport;
          return {
            x: item.labelX * viewport.zoom + viewport.x,
            y: item.labelY * viewport.zoom + viewport.y,
          };
        };

        return (
          <g key={edge.id}>
            {visual.isGlowVisible && (
              <path
                d={item.path}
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
              d={item.path}
              stroke="transparent"
              strokeWidth={20}
              strokeOpacity={0}
              fill="none"
              pointerEvents="stroke"
              onClick={(event) => {
                event.stopPropagation();
                const handlers = handlersRef.current.actions;
                if (!isEditable) {
                  handlers.clearEdgeClickTimer();
                  handlers.selectEdge(edge.id);
                  return;
                }
                const position = labelPosition();
                handlers.handleGraphCanvasEdgeClick({
                  edgeId: edge.id,
                  sourceId: edge.source,
                  targetId: edge.target,
                  context: edge.context ?? "",
                  relationships: edge.relationships ?? [],
                  x: position.x,
                  y: position.y,
                });
              }}
              onMouseEnter={() => {
                const position = labelPosition();
                handlersRef.current.actions.handleGraphCanvasEdgeHover(
                  edge.id,
                  edge.context ?? "",
                  position.x,
                  position.y,
                );
              }}
              onMouseLeave={() => {
                handlersRef.current.actions.clearHoveredEdgeTooltip(edge.id);
              }}
              onDoubleClick={(event) => {
                if (!isEditable) {
                  return;
                }
                event.stopPropagation();
                handlersRef.current.actions.handleGraphCanvasEdgeDoubleClick(
                  edge.source,
                  edge.target,
                  edge.context ?? "",
                  edge.id,
                );
              }}
              onContextMenu={(event: ReactMouseEvent<SVGPathElement>) => {
                if (!isEditable) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                const handlers = handlersRef.current;
                // The menu is absolutely positioned inside the canvas shell, so
                // convert viewport coordinates to shell space.
                const shell = handlers.shellRef?.current ?? null;
                if (shell !== null) {
                  const rect = shell.getBoundingClientRect();
                  handlers.actions.openEdgeContextMenu(event.clientX - rect.left, event.clientY - rect.top, edge.id);
                } else {
                  handlers.actions.openEdgeContextMenu(event.clientX, event.clientY, edge.id);
                }
              }}
            />
            <path
              d={item.path}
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
    </>
  );
});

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
  // Build the node lookup once per node-list change; the previous per-edge
  // `.find()` scans made edge painting O(E × N) on every viewport frame.
  const nodeById = useMemo(
    () => new Map(graphCanvasNodes.map((node) => [node.id, node])),
    [graphCanvasNodes],
  );

  const actions = controller.actions;
  const handlersRef = useRef<EdgeHandlers>({
    viewport: rfViewport,
    shellRef: graphCanvasShellRef,
    actions,
  });
  handlersRef.current = {
    viewport: rfViewport,
    shellRef: graphCanvasShellRef,
    actions,
  };

  // Per-edge geometry cache: an edge is recomputed only when its payload, an
  // endpoint node object, selection state, violations, or the delete-pending
  // highlight changes. Node objects are identity-stable between position
  // changes (see buildGraphCanvasFlowNodes), so dragging one card rebuilds only
  // the edges touching it.
  const geometryCacheRef = useRef<Map<string, GraphCanvasEdgeGeometryCacheEntry>>(new Map());
  const deletePendingEdgeId = edgeContextMenu?.edgeId ?? "";

  const geometry = useMemo(
    () =>
      resolveGraphCanvasEdgeGeometry({
        edges,
        nodeById,
        selectedCanvasNodeId,
        selectedEdgeId,
        edgeViolations,
        deletePendingEdgeId,
        cache: geometryCacheRef.current,
      }),
    [edges, nodeById, selectedCanvasNodeId, selectedEdgeId, edgeViolations, deletePendingEdgeId],
  );

  // Cull against the visible viewport. The cull key is quantized, so panning or
  // zooming inside one bucket keeps the same visible edge list and the memoized
  // subtree is skipped; the parent <g> transform still follows every frame.
  const shellSize = useCanvasShellSize(graphCanvasShellRef);
  const cullKey = quantizedCanvasCullKey(rfViewport, shellSize);
  const visibleGeometry = useMemo(() => {
    if (shellSize.width <= 0 || shellSize.height <= 0) {
      return geometry;
    }

    const rect = canvasViewportWorldRect(
      rfViewport,
      shellSize.width,
      shellSize.height,
      CANVAS_EDGE_CULL_OVERSCAN_PX,
    );
    return cullGraphCanvasEdgeGeometry(geometry, rect);
    // The live viewport is read on purpose: cullKey quantizes it so the list is
    // only rebuilt when the viewport leaves the current bucket.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geometry, cullKey, shellSize.width, shellSize.height]);

  return (
    <>
      {visibleGeometry.length > 0 && (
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
            <EdgePaths geometry={visibleGeometry} handlersRef={handlersRef} />
          </g>
        </svg>
      )}
      {visibleGeometry.map((item) => {
        if (item.violations.length === 0 || !item.isEditable) {
          return null;
        }

        const primary = item.violations.find((violation) => violation.severity === "error") ?? item.violations[0];
        const fixLabel = edgeTypeFixLabel(primary);

        return (
          <button
            key={`quickfix:${item.id}`}
            type="button"
            className={[
              "graph-canvas-quickfix",
              primary.severity === "error" ? "graph-canvas-quickfix-error" : "graph-canvas-quickfix-warn",
            ].join(" ")}
            style={{
              left: item.labelX * rfViewport.zoom + rfViewport.x,
              top: item.labelY * rfViewport.zoom + rfViewport.y,
            }}
            title={primary.message}
            aria-label={`Quick fix: ${primary.message}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              void actions.quickFixEdge(
                {
                  sourceId: item.edge.source,
                  targetId: item.edge.target,
                  context: item.edge.context ?? "",
                  relationships: item.edge.relationships ?? [],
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
