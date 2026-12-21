import {
  useCallback,
  useMemo,
  useRef,
  type MutableRefObject,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { Edge, Node, ReactFlowInstance } from "@xyflow/react";

import { canvasZoomAroundPoint } from "../lib/canvasZoom";
import { getWailsCreateGraphFileNote } from "../lib/imageUploader";
import type { GraphCanvasSurfaceProps } from "../components/GraphCanvasSurface";
import type { GraphCanvasFlowEdgeData } from "../lib/graphCanvasUtils";
import type {
  EdgeToolbarState,
  GraphCanvasOverlayActions,
  HoveredEdgeTooltip,
} from "../components/graphCanvasOverlayController";
import type {
  EdgeTypeViolation,
  GraphCanvasFlowNodeData,
  GraphCanvasPosition,
  GraphCreateType,
} from "../types";
import { useLatestRef } from "./useLatestRef";

/** Overlay actions this hook owns; the host app adds the section actions. */
type GraphCanvasOverlayBaseActions = Omit<
  GraphCanvasOverlayActions,
  "onCreateSection" | "onRenameSection" | "onDeleteSection"
>;

type GraphCanvasEdgeClickPayload = {
  edgeId: string;
  sourceId: string;
  targetId: string;
  context: string;
  relationships: string[];
  x: number;
  y: number;
};

type UseGraphCanvasSurfaceActionsArgs = {
  clearEdgeClickTimer: () => void;
  updateIntersectingNodes: (nodeId: string, position: GraphCanvasPosition) => void;
  clearIntersectingNodes: () => void;
  handleGraphCanvasEdgeClick: (edge: GraphCanvasEdgeClickPayload) => void;
  handleGraphCanvasEdgeHover: (edgeId: string, context: string, x: number, y: number) => void;
  handleGraphCanvasEdgeDoubleClick: (sourceId: string, targetId: string, context: string, edgeId: string) => void;
  handlePersistEdgeToolbar: (state: EdgeToolbarState) => Promise<void>;
  handleEdgeTypeQuickFix: (edge: {
    sourceId: string;
    targetId: string;
    context: string;
    relationships: string[];
  }, violation: EdgeTypeViolation) => Promise<void>;
  handleFixAllEdgeViolations: () => Promise<void>;
  handleDeleteEdge: (sourceId: string, targetId: string) => Promise<void>;
  handleGraphCanvasOverlayNodeClick: (event: ReactMouseEvent<HTMLDivElement>, nodeId: string) => void;
  handleGraphCanvasOverlayNodeDoubleClick: (event: ReactMouseEvent<HTMLDivElement>, nodeId: string) => void;
  handleGraphCanvasOverlayPointerDown: (event: ReactPointerEvent<HTMLDivElement>, nodeId: string) => void;
  handleConnectionHandlePointerDown: (event: ReactPointerEvent<HTMLDivElement>, nodeId: string) => void;
  handleGraphCanvasNodeDescriptionSave: (nodeId: string, description: string) => Promise<void> | void;
  handleGraphCanvasNodeTitleSave: (nodeId: string, title: string) => Promise<void> | void;
  handleGraphCanvasNodeBodySave: (nodeId: string, body: string, baseUpdatedAt?: string) => Promise<void> | void;
  handleGraphCanvasNodeStatusChange: (nodeId: string, status: string) => Promise<void> | void;
  handleOpenCanvasNodeInRightRail: (nodeId: string) => void;
  previewGraphCanvasNodeLayout: (nodeId: string, layout: { width?: number; height?: number; zIndex?: number; position?: GraphCanvasPosition }) => void;
  persistGraphCanvasNodeLayout: (nodeId: string, layout: { width?: number; height?: number; zIndex?: number; position?: GraphCanvasPosition }) => Promise<void> | void;
  handleMergeDocuments: () => Promise<void> | void;
  handleCreateGraphDocument: (type: GraphCreateType) => Promise<void> | void;
  handleGraphCanvasFilesDrop: (files: FileList | File[]) => Promise<void> | void;
  handleRefreshGraphTree: () => Promise<void> | void;
  reloadCanvas: () => void;
  handleToggleGraphCanvasLayout: () => Promise<void> | void;
  handleGraphCanvasSearchNext: () => void;
  handleGraphCanvasSearchPrevious: () => void;
  handleGraphCanvasNodesApplied: (positions: Record<string, GraphCanvasPosition>) => void;
  handleOpenCanvasDocument: (nodeId: string) => void;
  updateGraphCanvasNodePosition: (nodeId: string, position: GraphCanvasPosition) => void;
  persistGraphCanvasPosition: (nodeId: string, position: GraphCanvasPosition) => Promise<void> | void;
  persistGraphCanvasViewport: (viewport: { x: number; y: number; zoom: number }) => Promise<void> | void;
  setHoveredEdgeTooltip: (value: HoveredEdgeTooltip | null | ((current: HoveredEdgeTooltip | null) => HoveredEdgeTooltip | null)) => void;
  setSelectedEdgeId: (edgeId: string) => void;
  setEdgeToolbar: (state: EdgeToolbarState | null) => void;
  setGraphCanvasDragActive: (active: boolean) => void;
  setGraphCanvasNodeSearchTerm: (value: string) => void;
  setGraphCanvasNodeSearchIndex: (value: number) => void;
  graphCanvasFlowRef: MutableRefObject<ReactFlowInstance<Node<GraphCanvasFlowNodeData>, Edge<GraphCanvasFlowEdgeData>> | null>;
  setSelectedCanvasNodeId: (nodeId: string) => void;
  setCanvasContextMenu: (value: { x: number; y: number } | null) => void;
  setNodeContextMenu: (value: { x: number; y: number; nodeId: string } | null) => void;
  setEdgeContextMenu: (value: { x: number; y: number; edgeId: string } | null) => void;
  handleSetNodeColor: (nodeId: string, colorId: string | null) => Promise<void> | void;
  handleCanvasDeleteNode: (nodeId: string) => void;
  handleExportNodePdf: (nodeId: string) => void;
  handleRunCommandTask: (nodeId: string, taskName: string) => void;
  setShiftSelectedNodes: (nodeIds: string[]) => void;
  rfViewportRef: MutableRefObject<{ x: number; y: number; zoom: number }>;
};

export function useGraphCanvasSurfaceActions({
  clearEdgeClickTimer,
  updateIntersectingNodes,
  clearIntersectingNodes,
  handleGraphCanvasEdgeClick,
  handleGraphCanvasEdgeHover,
  handleGraphCanvasEdgeDoubleClick,
  handlePersistEdgeToolbar,
  handleEdgeTypeQuickFix,
  handleFixAllEdgeViolations,
  handleDeleteEdge,
  handleGraphCanvasOverlayNodeClick,
  handleGraphCanvasOverlayNodeDoubleClick,
  handleGraphCanvasOverlayPointerDown,
  handleConnectionHandlePointerDown,
  handleGraphCanvasNodeDescriptionSave,
  handleGraphCanvasNodeTitleSave,
  handleGraphCanvasNodeBodySave,
  handleGraphCanvasNodeStatusChange,
  handleOpenCanvasNodeInRightRail,
  previewGraphCanvasNodeLayout,
  persistGraphCanvasNodeLayout,
  handleMergeDocuments,
  handleCreateGraphDocument,
  handleGraphCanvasFilesDrop,
  handleRefreshGraphTree,
  reloadCanvas,
  handleToggleGraphCanvasLayout,
  handleGraphCanvasSearchNext,
  handleGraphCanvasSearchPrevious,
  handleGraphCanvasNodesApplied,
  handleOpenCanvasDocument,
  updateGraphCanvasNodePosition,
  persistGraphCanvasPosition,
  persistGraphCanvasViewport,
  setHoveredEdgeTooltip,
  setSelectedEdgeId,
  setEdgeToolbar,
  setGraphCanvasDragActive,
  setGraphCanvasNodeSearchTerm,
  setGraphCanvasNodeSearchIndex,
  graphCanvasFlowRef,
  setSelectedCanvasNodeId,
  setCanvasContextMenu,
  setNodeContextMenu,
  setEdgeContextMenu,
  handleSetNodeColor,
  handleCanvasDeleteNode,
  handleExportNodePdf,
  handleRunCommandTask,
  setShiftSelectedNodes,
  rfViewportRef,
}: UseGraphCanvasSurfaceActionsArgs): {
  graphCanvasOverlayActions: GraphCanvasOverlayBaseActions;
  graphCanvasSurfaceActions: GraphCanvasSurfaceProps["actions"];
} {
  const actionRefs = useLatestRef({
    clearEdgeClickTimer,
    updateIntersectingNodes,
    clearIntersectingNodes,
    handleGraphCanvasEdgeClick,
    handleGraphCanvasEdgeHover,
    handleGraphCanvasEdgeDoubleClick,
    handlePersistEdgeToolbar,
    handleEdgeTypeQuickFix,
    handleFixAllEdgeViolations,
    handleDeleteEdge,
    handleGraphCanvasOverlayNodeClick,
    handleGraphCanvasOverlayNodeDoubleClick,
    handleGraphCanvasOverlayPointerDown,
    handleConnectionHandlePointerDown,
    handleGraphCanvasNodeDescriptionSave,
    handleGraphCanvasNodeTitleSave,
    handleGraphCanvasNodeBodySave,
    handleGraphCanvasNodeStatusChange,
    handleOpenCanvasNodeInRightRail,
    previewGraphCanvasNodeLayout,
    persistGraphCanvasNodeLayout,
    handleMergeDocuments,
    handleCreateGraphDocument,
    handleGraphCanvasFilesDrop,
    handleRefreshGraphTree,
    reloadCanvas,
    handleToggleGraphCanvasLayout,
    handleGraphCanvasSearchNext,
    handleGraphCanvasSearchPrevious,
    handleGraphCanvasNodesApplied,
    handleOpenCanvasDocument,
    updateGraphCanvasNodePosition,
    persistGraphCanvasPosition,
    persistGraphCanvasViewport,
    handleSetNodeColor,
    handleCanvasDeleteNode,
    handleExportNodePdf,
    handleRunCommandTask,
  });

  // Ref to track drag position during active drag, avoiding state updates on every frame
  const dragPositionRef = useRef<{ nodeId: string; position: GraphCanvasPosition } | null>(null);

  const handleGraphCanvasClearHoveredTooltip = useCallback((edgeId: string) => {
    setHoveredEdgeTooltip((current) => current?.edgeId === edgeId ? null : current);
  }, [setHoveredEdgeTooltip]);

  const handleGraphCanvasPersistEdgeToolbar = useCallback((state: EdgeToolbarState) => {
    return actionRefs.current.handlePersistEdgeToolbar(state);
  }, []);

  const handleGraphCanvasEdgeTypeQuickFixBridge = useCallback((
    edge: { sourceId: string; targetId: string; context: string; relationships: string[] },
    violation: EdgeTypeViolation,
  ) => {
    return actionRefs.current.handleEdgeTypeQuickFix(edge, violation);
  }, []);

  const handleGraphCanvasFixAllViolationsBridge = useCallback(() => {
    return actionRefs.current.handleFixAllEdgeViolations();
  }, []);

  const handleGraphCanvasEdgeClickBridge = useCallback((edge: GraphCanvasEdgeClickPayload) => {
    actionRefs.current.handleGraphCanvasEdgeClick(edge);
  }, []);

  const handleGraphCanvasEdgeHoverBridge = useCallback((edgeId: string, context: string, x: number, y: number) => {
    actionRefs.current.handleGraphCanvasEdgeHover(edgeId, context, x, y);
  }, []);

  const handleGraphCanvasEdgeDoubleClickBridge = useCallback((sourceId: string, targetId: string, context: string, edgeId: string) => {
    actionRefs.current.handleGraphCanvasEdgeDoubleClick(sourceId, targetId, context, edgeId);
  }, []);

  const handleGraphCanvasDeleteEdgeBridge = useCallback((sourceId: string, targetId: string) => {
    return actionRefs.current.handleDeleteEdge(sourceId, targetId);
  }, []);

  const handleGraphCanvasOverlayNodeClickBridge = useCallback((event: ReactMouseEvent<HTMLDivElement>, nodeId: string) => {
    actionRefs.current.handleGraphCanvasOverlayNodeClick(event, nodeId);
  }, []);

  const handleGraphCanvasOverlayNodeDoubleClickBridge = useCallback((event: ReactMouseEvent<HTMLDivElement>, nodeId: string) => {
    actionRefs.current.handleGraphCanvasOverlayNodeDoubleClick(event, nodeId);
  }, []);

  const handleGraphCanvasOverlayNodePointerDownBridge = useCallback((event: ReactPointerEvent<HTMLDivElement>, nodeId: string) => {
    actionRefs.current.handleGraphCanvasOverlayPointerDown(event, nodeId);
  }, []);

  const handleGraphCanvasOverlayHandlePointerDownBridge = useCallback((event: ReactPointerEvent<HTMLDivElement>, nodeId: string) => {
    actionRefs.current.handleConnectionHandlePointerDown(event, nodeId);
  }, []);

  const handleGraphCanvasNodeDescriptionSaveBridge = useCallback((nodeId: string, description: string) => {
    void actionRefs.current.handleGraphCanvasNodeDescriptionSave(nodeId, description);
  }, []);

  const handleGraphCanvasNodeTitleSaveBridge = useCallback((nodeId: string, title: string) => {
    void actionRefs.current.handleGraphCanvasNodeTitleSave(nodeId, title);
  }, []);

  const handleGraphCanvasNodeBodySaveBridge = useCallback((nodeId: string, body: string, baseUpdatedAt?: string) => {
    void actionRefs.current.handleGraphCanvasNodeBodySave(nodeId, body, baseUpdatedAt);
  }, []);

  const handleGraphCanvasNodeStatusChangeBridge = useCallback((nodeId: string, status: string) => {
    void actionRefs.current.handleGraphCanvasNodeStatusChange(nodeId, status);
  }, []);

  const handleOpenNodeInRightRailBridge = useCallback((nodeId: string) => {
    setNodeContextMenu(null);
    actionRefs.current.handleOpenCanvasNodeInRightRail(nodeId);
  }, [setNodeContextMenu]);

  const handleOpenNodeInFullViewBridge = useCallback((nodeId: string) => {
    setNodeContextMenu(null);
    actionRefs.current.handleOpenCanvasDocument(nodeId);
  }, [setNodeContextMenu]);

  const handleGraphCanvasNodeResizePreviewBridge = useCallback((nodeId: string, width: number, height: number, position?: GraphCanvasPosition) => {
    actionRefs.current.previewGraphCanvasNodeLayout(nodeId, { width, height, ...(position ? { position } : {}) });
  }, []);

  const handleGraphCanvasNodeResizeCommitBridge = useCallback((nodeId: string, width: number, height: number, position?: GraphCanvasPosition) => {
    void actionRefs.current.persistGraphCanvasNodeLayout(nodeId, { width, height, ...(position ? { position } : {}) });
  }, []);

  const handleBringNodeToFrontBridge = useCallback((nodeId: string) => {
    void actionRefs.current.persistGraphCanvasNodeLayout(nodeId, { zIndex: Number.MAX_SAFE_INTEGER });
  }, []);

  const handleSendNodeToBackBridge = useCallback((nodeId: string) => {
    void actionRefs.current.persistGraphCanvasNodeLayout(nodeId, { zIndex: Number.MIN_SAFE_INTEGER });
  }, []);

  const handleGraphCanvasMergeDocumentsBridge = useCallback(() => {
    void actionRefs.current.handleMergeDocuments();
  }, []);

  const handleGraphCanvasCreateDocumentBridge = useCallback((type: GraphCreateType) => {
    void actionRefs.current.handleCreateGraphDocument(type);
  }, []);

  const handleGraphCanvasSetDragActive = useCallback((active: boolean) => {
    setGraphCanvasDragActive(active);
  }, [setGraphCanvasDragActive]);

  const handleGraphCanvasFilesDropBridge = useCallback((files: FileList | File[]) => {
    void actionRefs.current.handleGraphCanvasFilesDrop(files);
  }, []);

  const handleGraphCanvasFilesDropFromURIsBridge = useCallback((dataTransfer: DataTransfer, graphPath: string) => {
    // Try Wails binding first (desktop app).
    const createNote = getWailsCreateGraphFileNote();
    if (createNote) {
      // Extract URIs synchronously — dataTransfer data is cleared after the
      // event handler returns, so we cannot read it inside async callbacks.
      const fileURIs: string[] = [];
      const uriList = dataTransfer.getData("text/uri-list") ?? "";
      if (uriList.trim()) {
        fileURIs.push(...uriList.split("\n").map((u) => u.trim()).filter((u) => u.startsWith("file://")));
      }
      const plainText = dataTransfer.getData("text/plain") ?? "";
      if (!fileURIs.length && plainText.trim()) {
        const lines = plainText.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
        for (const line of lines) {
          if (line.startsWith("/")) {
            fileURIs.push("file://" + line);
          }
        }
      }
      const htmlText = dataTransfer.getData("text/html") ?? "";
      if (!fileURIs.length && htmlText.trim()) {
        const uriMatches = htmlText.matchAll(/file:\/\/[^\s"'<>]+/g);
        for (const m of uriMatches) {
          fileURIs.push(m[0]);
        }
      }

      if (fileURIs.length > 0) {
        const uris = [...fileURIs];
        void (async () => {
          for (const uri of uris) {
            try {
              await createNote(uri, graphPath);
            } catch (error) {
              console.error("[flow] Failed to create graph file note from URI", { uri, error });
            }
          }
        void actionRefs.current.handleRefreshGraphTree();
        actionRefs.current.reloadCanvas();
        })();
        return;
      }
    }

    // Browser fallback: use dataTransfer.files with the HTTP upload path.
    const files = dataTransfer.files;
    if (files && files.length > 0) {
      void actionRefs.current.handleGraphCanvasFilesDrop(files);
    }
  }, []);

  const handleGraphCanvasSearchTermChange = useCallback((value: string) => {
    setGraphCanvasNodeSearchTerm(value);
    setGraphCanvasNodeSearchIndex(0);
  }, [setGraphCanvasNodeSearchIndex, setGraphCanvasNodeSearchTerm]);

  const handleGraphCanvasSearchNextBridge = useCallback(() => {
    actionRefs.current.handleGraphCanvasSearchNext();
  }, []);

  const handleGraphCanvasSearchPreviousBridge = useCallback(() => {
    actionRefs.current.handleGraphCanvasSearchPrevious();
  }, []);

  const handleGraphCanvasLayoutToggleBridge = useCallback(() => {
    void actionRefs.current.handleToggleGraphCanvasLayout();
  }, []);

  const handleGraphCanvasSetFlowInstance = useCallback((instance: ReactFlowInstance<Node<GraphCanvasFlowNodeData>, Edge<GraphCanvasFlowEdgeData>>) => {
    graphCanvasFlowRef.current = instance;
  }, [graphCanvasFlowRef]);

  // Zoom the canvas viewport around the pointer, mirroring React Flow's own
  // wheel-zoom math (zoomOnScroll). Used when the pinch gesture originates over
  // the graph overlay (nodes are rendered above the React Flow pane), where
  // React Flow's wheel handler never fires — without this the webview would
  // zoom the whole page instead of the canvas.
  const handleGraphCanvasZoomByWheel = useCallback((deltaY: number, deltaMode: number, clientX: number, clientY: number) => {
    const instance = graphCanvasFlowRef.current;
    if (!instance) {
      return;
    }
    // Keep the flow point under the cursor fixed while zooming.
    const flowPoint = instance.screenToFlowPosition({ x: clientX, y: clientY });
    const nextViewport = canvasZoomAroundPoint(instance.getViewport(), deltaY, deltaMode, flowPoint);
    if (nextViewport === null) {
      return;
    }
    instance.setViewport(nextViewport);
  }, [graphCanvasFlowRef]);

  const handleGraphCanvasNodesAppliedBridge = useCallback((positions: Record<string, GraphCanvasPosition>) => {
    actionRefs.current.handleGraphCanvasNodesApplied(positions);
  }, []);

  const handleGraphCanvasNodeClickSurface = useCallback((nodeId: string) => {
    actionRefs.current.clearEdgeClickTimer();
    actionRefs.current.clearIntersectingNodes();
    setSelectedCanvasNodeId(nodeId);
    setSelectedEdgeId("");
    setEdgeToolbar(null);
  }, [setEdgeToolbar, setSelectedCanvasNodeId, setSelectedEdgeId]);

  const handleGraphCanvasNodeDoubleClickSurface = useCallback((nodeId: string) => {
    actionRefs.current.handleOpenCanvasDocument(nodeId);
  }, []);

  const handleGraphCanvasNodeDragSurface = useCallback((nodeId: string, position: GraphCanvasPosition) => {
    // Store drag position in ref to avoid state updates on every frame
    dragPositionRef.current = { nodeId, position };
    actionRefs.current.updateIntersectingNodes(nodeId, position);
  }, []);

  const handleGraphCanvasNodeDragStopSurface = useCallback((nodeId: string, position: GraphCanvasPosition) => {
    // Use the final position from ref if available, otherwise use the passed position
    const finalPosition = dragPositionRef.current?.nodeId === nodeId
      ? dragPositionRef.current.position
      : position;
    actionRefs.current.updateGraphCanvasNodePosition(nodeId, finalPosition);
    actionRefs.current.updateIntersectingNodes(nodeId, finalPosition);
    void actionRefs.current.persistGraphCanvasPosition(nodeId, finalPosition);
    dragPositionRef.current = null;
  }, []);

  const handleGraphCanvasContextMenuSurface = useCallback((x: number, y: number) => {
    setCanvasContextMenu({ x, y });
  }, [setCanvasContextMenu]);

  const handleGraphCanvasPaneClickSurface = useCallback(() => {
    actionRefs.current.clearEdgeClickTimer();
    actionRefs.current.clearIntersectingNodes();
    setHoveredEdgeTooltip(null);
    setSelectedCanvasNodeId("");
    setSelectedEdgeId("");
    setEdgeToolbar(null);
    setCanvasContextMenu(null);
    setNodeContextMenu(null);
    setEdgeContextMenu(null);
    setShiftSelectedNodes([]);
  }, [setCanvasContextMenu, setNodeContextMenu, setEdgeContextMenu, setEdgeToolbar, setHoveredEdgeTooltip, setSelectedCanvasNodeId, setSelectedEdgeId, setShiftSelectedNodes]);

  const handleGraphCanvasPersistViewportSurface = useCallback(() => {
    const viewport = rfViewportRef.current;
    void actionRefs.current.persistGraphCanvasViewport({
      x: viewport.x,
      y: viewport.y,
      zoom: viewport.zoom,
    });
  }, [rfViewportRef]);

  const handleGraphCanvasDeleteEdgeFromID = useCallback((edgeId: string) => {
    const parts = edgeId.split(":");
    if (parts.length >= 3 && parts[0] === "link") {
      void actionRefs.current.handleDeleteEdge(parts[1], parts[2]);
    }
  }, []);

  const closeCanvasContextMenu = useCallback(() => {
    setCanvasContextMenu(null);
  }, [setCanvasContextMenu]);

  const openNodeContextMenu = useCallback((x: number, y: number, nodeId: string) => {
    setNodeContextMenu({ x, y, nodeId });
  }, [setNodeContextMenu]);

  const closeNodeContextMenu = useCallback(() => {
    setNodeContextMenu(null);
  }, [setNodeContextMenu]);

  const openEdgeContextMenu = useCallback((x: number, y: number, edgeId: string) => {
    setEdgeContextMenu({ x, y, edgeId });
  }, [setEdgeContextMenu]);

  const closeEdgeContextMenu = useCallback(() => {
    setEdgeContextMenu(null);
  }, [setEdgeContextMenu]);

  /** Closes the menu and deletes the edge through the shared source/target delete path. */
  const deleteEdgeFromContextMenuBridge = useCallback((edgeId: string) => {
    setEdgeContextMenu(null);
    handleGraphCanvasDeleteEdgeFromID(edgeId);
  }, [handleGraphCanvasDeleteEdgeFromID, setEdgeContextMenu]);

  const setNodeColorBridge = useCallback((nodeId: string, colorId: string | null) => {
    setNodeContextMenu(null);
    void actionRefs.current.handleSetNodeColor(nodeId, colorId);
  }, [setNodeContextMenu]);

  const deleteNodeBridge = useCallback((nodeId: string) => {
    setNodeContextMenu(null);
    actionRefs.current.handleCanvasDeleteNode(nodeId);
  }, [setNodeContextMenu]);

  const exportNodePdfBridge = useCallback((nodeId: string) => {
    setNodeContextMenu(null);
    actionRefs.current.handleExportNodePdf(nodeId);
  }, [setNodeContextMenu]);

  const runCommandTaskBridge = useCallback((nodeId: string, taskName: string) => {
    setNodeContextMenu(null);
    actionRefs.current.handleRunCommandTask(nodeId, taskName);
  }, [setNodeContextMenu]);

  // Section persistence lives with the host app (it owns the canvas payload),
  // so the hook builds every other overlay action and App composes the rest.
  const graphCanvasOverlayActions = useMemo<GraphCanvasOverlayBaseActions>(() => ({
    clearEdgeClickTimer,
    selectEdge: setSelectedEdgeId,
    handleGraphCanvasEdgeClick: handleGraphCanvasEdgeClickBridge,
    handleGraphCanvasEdgeHover: handleGraphCanvasEdgeHoverBridge,
    clearHoveredEdgeTooltip: handleGraphCanvasClearHoveredTooltip,
    handleGraphCanvasEdgeDoubleClick: handleGraphCanvasEdgeDoubleClickBridge,
    setEdgeToolbarState: setEdgeToolbar,
    persistEdgeToolbar: handleGraphCanvasPersistEdgeToolbar,
    quickFixEdge: handleGraphCanvasEdgeTypeQuickFixBridge,
    fixAllEdgeViolations: handleGraphCanvasFixAllViolationsBridge,
    handleDeleteEdge: handleGraphCanvasDeleteEdgeBridge,
    onNodeClick: handleGraphCanvasOverlayNodeClickBridge,
    onNodeDoubleClick: handleGraphCanvasOverlayNodeDoubleClickBridge,
    onNodePointerDown: handleGraphCanvasOverlayNodePointerDownBridge,
    onHandlePointerDown: handleGraphCanvasOverlayHandlePointerDownBridge,
    onNodeDescriptionSave: handleGraphCanvasNodeDescriptionSaveBridge,
    onNodeTitleSave: handleGraphCanvasNodeTitleSaveBridge,
    onNodeBodySave: handleGraphCanvasNodeBodySaveBridge,
    openNodeInRightRail: handleOpenNodeInRightRailBridge,
    openNodeInFullView: handleOpenNodeInFullViewBridge,
    onNodeStatusChange: handleGraphCanvasNodeStatusChangeBridge,
    onNodeResizePreview: handleGraphCanvasNodeResizePreviewBridge,
    onNodeResizeCommit: handleGraphCanvasNodeResizeCommitBridge,
    onBringNodeToFront: handleBringNodeToFrontBridge,
    onSendNodeToBack: handleSendNodeToBackBridge,
    onMerge: handleGraphCanvasMergeDocumentsBridge,
    closeCanvasContextMenu,
    openNodeContextMenu,
    closeNodeContextMenu,
    openEdgeContextMenu,
    closeEdgeContextMenu,
    deleteEdgeFromContextMenu: deleteEdgeFromContextMenuBridge,
    setNodeColor: setNodeColorBridge,
    deleteNode: deleteNodeBridge,
    exportNodePdf: exportNodePdfBridge,
    runCommandTask: runCommandTaskBridge,
    createGraphDocument: handleGraphCanvasCreateDocumentBridge,
  }), [
    clearEdgeClickTimer,
    closeCanvasContextMenu,
    openNodeContextMenu,
    closeNodeContextMenu,
    openEdgeContextMenu,
    closeEdgeContextMenu,
    deleteEdgeFromContextMenuBridge,
    setNodeColorBridge,
    deleteNodeBridge,
    exportNodePdfBridge,
    runCommandTaskBridge,
    handleGraphCanvasClearHoveredTooltip,
    handleGraphCanvasCreateDocumentBridge,
    handleGraphCanvasDeleteEdgeBridge,
    handleGraphCanvasEdgeClickBridge,
    handleGraphCanvasEdgeDoubleClickBridge,
    handleGraphCanvasEdgeHoverBridge,
    handleGraphCanvasMergeDocumentsBridge,
    handleGraphCanvasNodeDescriptionSaveBridge,
    handleGraphCanvasNodeTitleSaveBridge,
    handleGraphCanvasNodeBodySaveBridge,
    handleOpenNodeInRightRailBridge,
    handleOpenNodeInFullViewBridge,
    handleGraphCanvasNodeStatusChangeBridge,
    handleGraphCanvasNodeResizeCommitBridge,
    handleGraphCanvasNodeResizePreviewBridge,
    handleGraphCanvasOverlayHandlePointerDownBridge,
    handleGraphCanvasOverlayNodeClickBridge,
    handleGraphCanvasOverlayNodeDoubleClickBridge,
    handleGraphCanvasOverlayNodePointerDownBridge,
    handleGraphCanvasPersistEdgeToolbar,
    handleGraphCanvasEdgeTypeQuickFixBridge,
    handleGraphCanvasFixAllViolationsBridge,
    handleBringNodeToFrontBridge,
    handleSendNodeToBackBridge,
    setEdgeToolbar,
    setSelectedEdgeId,
  ]);

  const graphCanvasSurfaceActions = useMemo<GraphCanvasSurfaceProps["actions"]>(() => ({
    setDragActive: handleGraphCanvasSetDragActive,
    handleFilesDrop: handleGraphCanvasFilesDropBridge,
    handleFilesDropFromURIs: handleGraphCanvasFilesDropFromURIsBridge,
    updateSearchTerm: handleGraphCanvasSearchTermChange,
    searchNext: handleGraphCanvasSearchNextBridge,
    searchPrevious: handleGraphCanvasSearchPreviousBridge,
    toggleLayout: handleGraphCanvasLayoutToggleBridge,
    setFlowInstance: handleGraphCanvasSetFlowInstance,
    handleNodeClick: handleGraphCanvasNodeClickSurface,
    handleNodeDoubleClick: handleGraphCanvasNodeDoubleClickSurface,
    handleNodeDrag: handleGraphCanvasNodeDragSurface,
    handleNodeDragStop: handleGraphCanvasNodeDragStopSurface,
    openCanvasContextMenu: handleGraphCanvasContextMenuSurface,
    clearCanvasSelection: handleGraphCanvasPaneClickSurface,
    persistViewport: handleGraphCanvasPersistViewportSurface,
    openEdgeContextMenu: openEdgeContextMenu,
    zoomCanvasByWheel: handleGraphCanvasZoomByWheel,
  }), [
    handleGraphCanvasContextMenuSurface,
    handleGraphCanvasDeleteEdgeFromID,
    handleGraphCanvasFilesDropBridge,
    handleGraphCanvasFilesDropFromURIsBridge,
    handleGraphCanvasLayoutToggleBridge,
    handleGraphCanvasNodeClickSurface,
    handleGraphCanvasNodeDoubleClickSurface,
    handleGraphCanvasNodeDragStopSurface,
    handleGraphCanvasNodeDragSurface,
    handleGraphCanvasNodesAppliedBridge,
    handleGraphCanvasPaneClickSurface,
    handleGraphCanvasPersistViewportSurface,
    openEdgeContextMenu,
    handleGraphCanvasSearchNextBridge,
    handleGraphCanvasSearchPreviousBridge,
    handleGraphCanvasSearchTermChange,
    handleGraphCanvasSetDragActive,
    handleGraphCanvasSetFlowInstance,
    handleGraphCanvasZoomByWheel,
  ]);

  return {
    graphCanvasOverlayActions,
    graphCanvasSurfaceActions,
  };
}