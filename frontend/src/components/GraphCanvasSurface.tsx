import {
  Background,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useViewport,
  type Edge,
  type EdgeTypes,
  type Node,
  type NodeChange,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Boxes, CalendarDays, ChevronLeft, ChevronRight, Clock, GitBranch, PaintbrushVertical, Play, Printer, Rows3, Search } from "lucide-react";
import { memo, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type MutableRefObject, type RefObject } from "react";

import { GraphCanvasOverlayEdges } from "./GraphCanvasOverlayEdges";
import { GraphCanvasOverlayFrames } from "./GraphCanvasOverlayFrames";
import { GraphCanvasOverlayInteraction } from "./GraphCanvasOverlayInteraction";
import { GraphCanvasOverlayNodes } from "./GraphCanvasOverlayNodes";
import { GraphCanvasOverlayDateColumns } from "./GraphCanvasOverlayDateColumns";
import { GraphCanvasOverlaySections } from "./GraphCanvasOverlaySections";
import type { GraphCanvasOverlayController } from "./graphCanvasOverlayController";
import { Input } from "./ui/input";

import { CANVAS_MAX_ZOOM, CANVAS_MIN_ZOOM, pinchScaleToWheelDelta } from "../lib/canvasZoom";
import { ContextEdge, EdgeEditContext, applyNodesPositions, buildGraphCanvasFlowEdges, type GraphCanvasFlowEdgeData } from "../lib/graphCanvasUtils";
import type { GraphCanvasFlowNodeData, GraphCanvasLayoutMode, GraphCanvasPosition, GraphCanvasResponse } from "../types";

export type GraphCanvasSurfaceActions = {
  setDragActive: (active: boolean) => void;
  handleFilesDrop: (files: FileList | File[]) => void;
  handleFilesDropFromURIs: (dataTransfer: DataTransfer, graphPath: string) => void;
  updateSearchTerm: (value: string) => void;
  searchNext: () => void;
  searchPrevious: () => void;
  toggleLayout: () => void;
  setFlowInstance: (instance: ReactFlowInstance<Node<GraphCanvasFlowNodeData>, Edge<GraphCanvasFlowEdgeData>>) => void;
  handleNodeClick: (nodeId: string) => void;
  handleNodeDoubleClick: (nodeId: string) => void;
  handleNodeDrag: (nodeId: string, position: GraphCanvasPosition) => void;
  handleNodeDragStop: (nodeId: string, position: GraphCanvasPosition) => void;
  openCanvasContextMenu: (x: number, y: number) => void;
  clearCanvasSelection: () => void;
  persistViewport: () => void;
  openEdgeContextMenu: (x: number, y: number, edgeId: string) => void;
  zoomCanvasByWheel: (deltaY: number, deltaMode: number, clientX: number, clientY: number) => void;
};

export type GraphCanvasSurfaceProps = {
  graphCanvasShellRef: RefObject<HTMLDivElement | null>;
  selectedGraphPath: string;
  graphCanvasDragActive: boolean;
  connectingFrom: string | null;
  graphCanvasData: GraphCanvasResponse;
  graphCanvasNodes: Node<GraphCanvasFlowNodeData>[];
  /** Optional prebuilt edges; when omitted the surface builds them from graphCanvasData and the overlay state. */
  graphCanvasEdges?: Edge<GraphCanvasFlowEdgeData>[];
  /** Optional custom edge-type registry; defaults to the canvas EDGE_TYPES. */
  edgeTypes?: EdgeTypes;
  graphCanvasNodeSearchTerm: string;
  graphCanvasNodeSearchHasMatches: boolean;
  graphCanvasNodeSearchSelectedIndex: number;
  graphCanvasNodeSearchMatchCount: number;
  normalizedGraphCanvasNodeSearchTerm: string;
  graphCanvasResettingLayout: boolean;
  graphCanvasLayoutMode: GraphCanvasLayoutMode;
  overlayController: GraphCanvasOverlayController;
  edgeDoubleClickAction: (sourceId: string, targetId: string, context: string) => void;
  actions: GraphCanvasSurfaceActions;
  /** Enters presentation mode; rendered as a toolbar button when provided. */
  presentationEnter?: () => void;
  shiftSelectedNodes: string[];
};

const EDGE_TYPES: EdgeTypes = { contextEdge: ContextEdge };

/**
 * ViewportRefBridge is the canvas subtree's single React Flow viewport
 * subscriber. It mirrors each viewport frame into FlowApp's ref (for on-demand
 * reads in drag/zoom math) and FlowApp's subscribed copy (consumed only by the
 * canvas overlay via the controller). Because the bridge lives inside the
 * canvas subtree, a viewport frame re-renders only the canvas — never the
 * sidebar, editors, or panels.
 */
function ViewportRefBridge({
  viewportRef,
  onViewport,
}: {
  viewportRef: MutableRefObject<{ x: number; y: number; zoom: number }>;
  onViewport: (viewport: { x: number; y: number; zoom: number }) => void;
}) {
  const viewport = useViewport();
  viewportRef.current = viewport;
  useEffect(() => {
    onViewport(viewport);
  }, [onViewport, viewport]);
  return null;
}

/**
 * Options the host app supplies so viewport frames and node changes can cross
 * the lazy boundary into app state without xyflow runtime imports above it.
 */
export type GraphCanvasViewportOptions = {
  /** Mirrors the live canvas viewport for on-demand reads (drag/zoom math). */
  viewportRef: MutableRefObject<{ x: number; y: number; zoom: number }>;
  /** Receives each viewport frame; App feeds the overlay's subscribed copy. */
  onViewport: (viewport: { x: number; y: number; zoom: number }) => void;
  /** Receives the position map after xyflow applied a batch of node changes. */
  onApplyNodeChanges: (positions: Record<string, GraphCanvasPosition>) => void;
};

/**
 * GraphCanvasViewport mounts the provider and the viewport bridge that used to
 * live at App's root, and owns the edge building and drag-change application
 * so every xyflow runtime helper stays inside this lazy chunk.
 */
function GraphCanvasSurfaceViewport({
  graphCanvasEdges,
  edgeTypes,
  viewportRef,
  onViewport,
  onApplyNodeChanges,
  ...surfaceProps
}: GraphCanvasSurfaceProps & GraphCanvasViewportOptions) {
  const edges = graphCanvasEdges ??
    buildGraphCanvasFlowEdges(
      surfaceProps.graphCanvasData,
      surfaceProps.overlayController.state.selectedCanvasNodeId,
      surfaceProps.overlayController.state.edgeViolations,
      surfaceProps.overlayController.state.edgeContextMenu?.edgeId ?? "",
    ).map((edge) =>
      surfaceProps.overlayController.state.selectedEdgeId !== "" && edge.id === surfaceProps.overlayController.state.selectedEdgeId
        ? { ...edge, selected: true }
        : edge,
    );
  const types = edgeTypes ?? EDGE_TYPES;

  return (
    <ReactFlowProvider>
      <ViewportRefBridge viewportRef={viewportRef} onViewport={onViewport} />
      <GraphCanvasSurfaceComponent
        {...surfaceProps}
        graphCanvasEdges={edges}
        edgeTypes={types}
        onApplyNodeChanges={onApplyNodeChanges}
      />
    </ReactFlowProvider>
  );
}

function setDragState(event: ReactDragEvent<HTMLElement>, selectedGraphPath: string, setDragActive: (active: boolean) => void): void {
  event.preventDefault();
  if (selectedGraphPath !== "") {
    setDragActive(true);
  }
}

function GraphCanvasSurfaceComponent({
  graphCanvasShellRef,
  selectedGraphPath,
  graphCanvasDragActive,
  connectingFrom,
  graphCanvasData,
  graphCanvasNodes,
  graphCanvasEdges,
  edgeTypes,
  onApplyNodeChanges,
  graphCanvasNodeSearchTerm,
  graphCanvasNodeSearchHasMatches,
  graphCanvasNodeSearchSelectedIndex,
  graphCanvasNodeSearchMatchCount,
  normalizedGraphCanvasNodeSearchTerm,
  graphCanvasResettingLayout,
  graphCanvasLayoutMode,
  overlayController,
  edgeDoubleClickAction,
  actions,
  presentationEnter,
  shiftSelectedNodes,
}: GraphCanvasSurfaceProps & { onApplyNodeChanges: (positions: Record<string, GraphCanvasPosition>) => void }) {
  const [showComponentFrames, setShowComponentFrames] = useState(false);
  const [showDependenciesOnly, setShowDependenciesOnly] = useState(false);
  const flowInstanceRef = useRef<ReactFlowInstance<Node<GraphCanvasFlowNodeData>, Edge<GraphCanvasFlowEdgeData>> | null>(null);
  const fittedGraphPathRef = useRef("");

  // A graph opened for the first time has no saved viewport. Its seeded layout
  // can start far from the origin, so frame the whole graph once it renders
  // instead of leaving the user on an empty corner of the canvas.
  useEffect(() => {
    if (graphCanvasData.selectedGraph !== selectedGraphPath) {
      return;
    }
    if (graphCanvasData.viewport != null || graphCanvasData.nodes.length === 0) {
      return;
    }
    if (fittedGraphPathRef.current === selectedGraphPath) {
      return;
    }
    let cancelled = false;
    let attempts = 0;
    let timer: number | undefined;
    const fitWhenReady = () => {
      if (cancelled) {
        return;
      }
      attempts += 1;
      const instance = flowInstanceRef.current;
      if (instance === null) {
        if (attempts < 20) {
          timer = window.setTimeout(fitWhenReady, 50);
        }
        return;
      }
      if (typeof instance.fitView !== "function") {
        return;
      }
      void instance.fitView({ padding: 0.12, maxZoom: 1 }).then((fitted) => {
        // The pane may not have measured its size yet on the first frame, and
        // nodes may still be missing from the store. Retry briefly until the
        // fit is applied.
        if (fitted) {
          if (!cancelled) {
            fittedGraphPathRef.current = selectedGraphPath;
          }
          return;
        }
        if (!cancelled && attempts < 20) {
          timer = window.setTimeout(fitWhenReady, 50);
        }
      });
    };
    const frame = window.requestAnimationFrame(fitWhenReady);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
    };
  }, [graphCanvasData, selectedGraphPath]);
  const dateLayoutMode = graphCanvasLayoutMode === "timeline" || graphCanvasLayoutMode === "calendar"
    ? graphCanvasLayoutMode
    : null;
  const layoutToggleLabel = graphCanvasLayoutMode === "user"
    ? "Switch to horizontal layout"
    : graphCanvasLayoutMode === "horizontal"
      ? "Switch to timeline layout"
      : graphCanvasLayoutMode === "timeline"
        ? "Switch to calendar layout"
        : "Switch to user-adjusted layout";
  const trimmedSelectedGraphPath = selectedGraphPath.trim();
  const hasComponentFrames = trimmedSelectedGraphPath !== "" && graphCanvasNodes.some(
    (node) => node.data.graph.trim().startsWith(`${trimmedSelectedGraphPath}/`),
  );
  const hasDependencyEdges = (graphCanvasData?.edges ?? []).some((edge) => edge.kind === "link");
  const visibleEdges = showDependenciesOnly
    ? (graphCanvasData?.edges ?? []).filter((edge) => edge.kind === "link")
    : undefined;
  // Trackpad pinch / Ctrl+wheel over the canvas must zoom the canvas only —
  // never the whole app. React Flow's own wheel handler only covers its pane,
  // but graph nodes are rendered in the overlay above it, so gestures over a
  // node would otherwise fall through to the webview's page zoom. Capture the
  // event at the shell (before React Flow) to always preventDefault the page
  // zoom, and zoom the canvas manually when the event is over the overlay.
  useEffect(() => {
    const shell = graphCanvasShellRef.current;
    if (!shell) {
      return;
    }

    const handleShellWheelCapture = (event: WheelEvent) => {
      // Only page-zoom gestures (touchpad pinch arrives as Ctrl+wheel).
      if (!event.ctrlKey && !event.metaKey) {
        return;
      }
      const target = event.target instanceof Node ? event.target : null;
      if (target === null || !shell.contains(target)) {
        return;
      }
      // Stop the browser/webview from zooming the whole page. React Flow's
      // own handler still runs (preventDefault does not stop propagation)
      // and zooms the canvas for gestures over its pane.
      event.preventDefault();
      // If the gesture is over the React Flow pane, React Flow handles the
      // zoom. Over the overlay (nodes), zoom the canvas manually.
      const flowPane = shell.querySelector(".react-flow__pane");
      if (flowPane !== null && flowPane.contains(target)) {
        return;
      }
      actions.zoomCanvasByWheel(event.deltaY, event.deltaMode, event.clientX, event.clientY);
    };

    shell.addEventListener("wheel", handleShellWheelCapture, { capture: true, passive: false });
    return () => {
      shell.removeEventListener("wheel", handleShellWheelCapture, { capture: true });
    };
  }, [actions, graphCanvasShellRef]);

  // The Linux desktop shell forwards touchpad pinch gestures here (WebKitGTK
  // consumes them as page zoom), so pinch over the canvas zooms the graph at the
  // gesture position instead of the whole window.
  useEffect(() => {
    const handleCanvasPinch = (event: Event) => {
      const detail = (event as CustomEvent<{ scale?: number; x?: number; y?: number }>).detail;
      if (detail === undefined || typeof detail.scale !== "number" || typeof detail.x !== "number" || typeof detail.y !== "number") {
        return;
      }
      const deltaY = pinchScaleToWheelDelta(detail.scale);
      if (deltaY === 0) {
        return;
      }
      const shell = graphCanvasShellRef.current;
      if (shell === null) {
        return;
      }
      const rect = shell.getBoundingClientRect();
      if (detail.x < rect.left || detail.x > rect.right || detail.y < rect.top || detail.y > rect.bottom) {
        return;
      }
      actions.zoomCanvasByWheel(deltaY, 0, detail.x, detail.y);
    };

    window.addEventListener("flow:canvas-pinch", handleCanvasPinch);
    return () => {
      window.removeEventListener("flow:canvas-pinch", handleCanvasPinch);
    };
  }, [actions, graphCanvasShellRef]);

  return (
    <div
      ref={graphCanvasShellRef}
      className={`graph-canvas-shell${connectingFrom !== null ? " canvas-connecting-mode" : ""}${graphCanvasDragActive ? " graph-canvas-shell-dragover" : ""}`}
      onDragEnter={(event) => setDragState(event, selectedGraphPath, actions.setDragActive)}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        if (selectedGraphPath !== "") {
          actions.setDragActive(true);
        }
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        const related = event.relatedTarget;
        if (related instanceof HTMLElement && event.currentTarget.contains(related)) {
          return;
        }
        actions.setDragActive(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        actions.setDragActive(false);
        if (selectedGraphPath === "") {
          return;
        }
        // In Wails desktop mode, always use the URI-based path because the
        // HTTP multipart upload does not work through the Wails asset server.
        // This handles both images and PDFs on all platforms.
        actions.handleFilesDropFromURIs(event.dataTransfer, selectedGraphPath);
      }}
    >
      <div className="graph-canvas-toolbar">
        <div className="graph-canvas-node-search" role="search" aria-label="Graph canvas node search">
          <Search size={14} aria-hidden="true" />
          <Input
            type="search"
            value={graphCanvasNodeSearchTerm}
            onChange={(event) => actions.updateSearchTerm(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                actions.searchNext();
                return;
              }

              if (event.key === "ArrowUp") {
                event.preventDefault();
                actions.searchPrevious();
                return;
              }

              if (event.key === "Enter") {
                event.preventDefault();
                if (event.shiftKey) {
                  actions.searchPrevious();
                  return;
                }
                actions.searchNext();
              }
            }}
            placeholder="Search nodes by title"
            aria-label="Search graph nodes"
            className="graph-canvas-node-search-input"
          />
          <span className="graph-canvas-node-search-count" aria-live="polite">
            {graphCanvasNodeSearchHasMatches
              ? `${Math.max(graphCanvasNodeSearchSelectedIndex + 1, 0)}/${graphCanvasNodeSearchMatchCount}`
              : normalizedGraphCanvasNodeSearchTerm === "" ? "" : "0"}
          </span>
          <button
            type="button"
            className="graph-canvas-node-search-nav"
            aria-label="Previous matching node"
            onClick={actions.searchPrevious}
            disabled={!graphCanvasNodeSearchHasMatches}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="graph-canvas-node-search-nav"
            aria-label="Next matching node"
            onClick={actions.searchNext}
            disabled={!graphCanvasNodeSearchHasMatches}
          >
            <ChevronRight size={14} />
          </button>
        </div>
        {presentationEnter !== undefined && (
          <button
            className="graph-canvas-layout-reset"
            type="button"
            onClick={presentationEnter}
            aria-label="Enter presentation mode"
            title="Enter presentation mode (p)"
          >
            <Play size={14} />
          </button>
        )}
        {hasComponentFrames && (
          <button
            className="graph-canvas-layout-reset"
            type="button"
            onClick={() => setShowComponentFrames((current) => !current)}
            aria-label="Toggle component frames"
            aria-pressed={showComponentFrames}
            title={showComponentFrames ? "Hide component frames" : "Show component frames"}
          >
            <Boxes size={14} />
          </button>
        )}
        {hasDependencyEdges && (
          <button
            className="graph-canvas-layout-reset"
            type="button"
            onClick={() => setShowDependenciesOnly((current) => !current)}
            aria-label="Show dependency links only"
            aria-pressed={showDependenciesOnly}
            title={showDependenciesOnly ? "Show all links" : "Show dependency links only"}
          >
            <GitBranch size={14} />
          </button>
        )}
        {shiftSelectedNodes.length > 0 && (
          <button
            className="graph-canvas-layout-reset"
            type="button"
            onClick={() => {
              void import("../lib/exportPdf").then(({ printNodesAsPdf }) => printNodesAsPdf(shiftSelectedNodes));
            }}
            aria-label={
              shiftSelectedNodes.length === 1
                ? "Export selected node as PDF"
                : `Export ${shiftSelectedNodes.length} selected nodes as PDF`
            }
            title={
              shiftSelectedNodes.length === 1
                ? "Export selected node as PDF"
                : `Export ${shiftSelectedNodes.length} selected nodes as PDF`
            }
          >
            <Printer size={14} />
          </button>
        )}
        <button
          className="graph-canvas-layout-reset"
          type="button"
          onClick={actions.toggleLayout}
          disabled={graphCanvasResettingLayout}
          aria-label={layoutToggleLabel}
          aria-pressed={graphCanvasLayoutMode !== "user"}
          title={layoutToggleLabel}
        >
          {graphCanvasLayoutMode === "user" ? <Rows3 size={14} />
            : graphCanvasLayoutMode === "horizontal" ? <Clock size={14} />
              : graphCanvasLayoutMode === "timeline" ? <CalendarDays size={14} />
                : <PaintbrushVertical size={14} />}
        </button>
      </div>
      <EdgeEditContext.Provider value={edgeDoubleClickAction}>
        <ReactFlow
          key={selectedGraphPath}
          onInit={(instance) => {
            flowInstanceRef.current = instance;
            actions.setFlowInstance(instance);
          }}
          defaultViewport={graphCanvasData.viewport ?? { x: 0, y: 0, zoom: 1 }}
          minZoom={CANVAS_MIN_ZOOM}
          maxZoom={CANVAS_MAX_ZOOM}
          nodes={graphCanvasNodes}
          edges={graphCanvasEdges}
          // Nodes are rendered by the overlay above; React Flow's own ghost
          // nodes and handles only need to exist inside the viewport, so large
          // graphs do not pay for hundreds of invisible DOM nodes either.
          onlyRenderVisibleElements
          onNodesChange={(changes) => onApplyNodeChanges(applyNodesPositions(graphCanvasNodes, changes))}
          onNodeClick={(_, node) => actions.handleNodeClick(node.id)}
          onNodeDoubleClick={(_, node) => actions.handleNodeDoubleClick(node.id)}
          onNodeDrag={(_, node) => actions.handleNodeDrag(node.id, node.position)}
          onNodeDragStop={(_, node) => actions.handleNodeDragStop(node.id, node.position)}
          onPaneContextMenu={(event) => {
            event.preventDefault();
            const shell = graphCanvasShellRef.current;
            if (shell === null) {
              return;
            }
            const rect = shell.getBoundingClientRect();
            actions.openCanvasContextMenu(event.clientX - rect.left, event.clientY - rect.top);
          }}
          onPaneClick={actions.clearCanvasSelection}
          onMoveEnd={actions.persistViewport}
          nodesDraggable={false}
          panOnDrag
          zoomOnScroll
          zoomOnPinch
          zoomOnDoubleClick={false}
          nodesConnectable={false}
          elementsSelectable
          proOptions={{ hideAttribution: true }}
          edgeTypes={edgeTypes}
          onEdgeContextMenu={(event, edge) => {
            event.preventDefault();
            if (!edge.id.startsWith("link:")) {
              return;
            }
            const shell = graphCanvasShellRef.current;
            if (shell === null) {
              return;
            }
            const rect = shell.getBoundingClientRect();
            actions.openEdgeContextMenu(event.clientX - rect.left, event.clientY - rect.top, edge.id);
          }}
        >
          <Controls showInteractive={false} />
          <Background gap={32} color="var(--muted-foreground)" />
        </ReactFlow>
      </EdgeEditContext.Provider>
      <GraphCanvasOverlayInteraction controller={overlayController} />
      <div className="graph-canvas-overlay">
        {showComponentFrames ? (
          <GraphCanvasOverlayFrames
            nodes={graphCanvasNodes}
            selectedGraphPath={selectedGraphPath}
            viewport={overlayController.state.rfViewport}
          />
        ) : null}
        {dateLayoutMode !== null ? (
          <GraphCanvasOverlayDateColumns
            nodes={graphCanvasNodes}
            mode={dateLayoutMode}
            viewport={overlayController.state.rfViewport}
          />
        ) : null}
        <GraphCanvasOverlaySections
          nodes={graphCanvasNodes}
          sections={overlayController.state.sections}
          viewport={overlayController.state.rfViewport}
          onRename={overlayController.actions.onRenameSection}
          onDelete={overlayController.actions.onDeleteSection}
        />
        <GraphCanvasOverlayEdges
          controller={overlayController}
          graphCanvasShellRef={graphCanvasShellRef}
          edges={visibleEdges}
        />
        <GraphCanvasOverlayNodes controller={overlayController} graphCanvasShellRef={graphCanvasShellRef} />
      </div>
    </div>
  );
}

export const GraphCanvasSurface = memo(GraphCanvasSurfaceComponent);

/**
 * Lazy entry point for React.lazy. Carries the same props as the surface plus
 * the viewport-bridge options, so the host can render it without importing
 * xyflow runtime code into the eager graph.
 */
export function GraphCanvasSurfaceLazyEntry(props: GraphCanvasSurfaceProps & GraphCanvasViewportOptions) {
  return <GraphCanvasSurfaceViewport {...props} />;
}