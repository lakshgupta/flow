import { memo, useMemo, lazy, Suspense, type MutableRefObject, type RefObject } from "react";
import type { Node } from "@xyflow/react";

import type { GraphCanvasFlowNodeData, GraphCanvasPosition, GraphCanvasResponse, GraphCreateType, GraphTreeResponse, HomeFormState, SurfaceState } from "../types";
import type { RichTextEditorHandle } from "./editor/RichTextEditor";
import type { GraphCanvasOverlayController } from "./graphCanvasOverlayController";
import type { GraphCanvasSurfaceActions } from "./GraphCanvasSurface";
const LazyGraphCanvasSurface = lazy(() => import("./GraphCanvasSurface").then((m) => ({ default: m.GraphCanvasSurfaceLazyEntry })));
import { GraphEmptyState } from "./GraphEmptyState";
import { HomeSurface } from "./HomeSurface";
import { usePresentationMode } from "../hooks/usePresentationMode";
import { PresentationOverlay } from "./PresentationOverlay";


type MiddleContentProps = {
  activeSurface: SurfaceState;
  isThreadStackOpen: boolean;
  renderCenterDocumentShell: (isMaximizedRightRail: boolean) => React.ReactNode;
  // Home surface props
  homeMutationError: string;
  showFreshStartGuide: boolean;
  homeDocumentEditorRef: RefObject<RichTextEditorHandle | null>;
  homeInlineReferences: GraphTreeResponse["home"]["inlineReferences"];
  editorScrollTarget: string | null;
  homeFormState: HomeFormState;
  homeSurfaceActions: ReturnType<typeof import("../hooks/useHomeSurfaceActions").useHomeSurfaceActions>;
  /** Center-pane Pinned page, rendered while the pinned surface is active. */
  pinnedSurface?: React.ReactNode;
  /** Center-pane Inbox, rendered while the inbox surface is active. */
  inboxSurface?: React.ReactNode;
  searchQuery?: string;
  searchIndex?: number;
  // Graph canvas props
  graphCanvasShellRef: RefObject<HTMLDivElement | null>;
  selectedGraphPath: string;
  graphCanvasDragActive: boolean;
  connectingFrom: string | null;
  graphCanvasData: GraphCanvasResponse | null;
  graphCanvasNodes: Node<GraphCanvasFlowNodeData>[];
  viewportRef: MutableRefObject<{ x: number; y: number; zoom: number }>;
  onViewport: (viewport: { x: number; y: number; zoom: number }) => void;
  onApplyNodeChanges: (positions: Record<string, GraphCanvasPosition>) => void;
  graphCanvasNodeSearchTerm: string;
  graphCanvasNodeSearchHasMatches: boolean;
  graphCanvasNodeSearchSelectedIndex: number;
  graphCanvasNodeSearchMatchCount: number;
  normalizedGraphCanvasNodeSearchTerm: string;
  graphCanvasResettingLayout: boolean;
  graphCanvasLayoutMode: import("../types").GraphCanvasLayoutMode;
  overlayController: GraphCanvasOverlayController;
  handleEdgeDoubleClickAction: (sourceId: string, targetId: string, context: string) => void;
  graphCanvasSurfaceActions: GraphCanvasSurfaceActions;
  // Graph canvas state
  graphCanvasError: string;
  graphCanvasLoading: boolean;
  graphCreateError: string;
  graphCreatePendingType: GraphCreateType | "";
  graphEmptyStateActions: {
    setDragActive: (active: boolean) => void;
    handleFilesDrop: (files: FileList | File[]) => void;
    handleFilesDropFromURIs: (dataTransfer: DataTransfer, graphPath: string) => void;
    createGraphDocument: (type: GraphCreateType) => void;
  };
  shiftSelectedNodes: string[];
};

function MiddleContentComponent({
  activeSurface,
  isThreadStackOpen,
  renderCenterDocumentShell,
  homeMutationError,
  showFreshStartGuide,
  homeDocumentEditorRef,
  homeInlineReferences,
  editorScrollTarget,
  homeFormState,
  homeSurfaceActions,
  pinnedSurface,
  inboxSurface,
  searchQuery = "",
  searchIndex = 0,
  graphCanvasShellRef,
  selectedGraphPath,
  graphCanvasDragActive,
  connectingFrom,
  graphCanvasData,
  graphCanvasNodes,
  viewportRef,
  onViewport,
  onApplyNodeChanges,
  graphCanvasNodeSearchTerm,
  graphCanvasNodeSearchHasMatches,
  graphCanvasNodeSearchSelectedIndex,
  graphCanvasNodeSearchMatchCount,
  normalizedGraphCanvasNodeSearchTerm,
  graphCanvasResettingLayout,
  graphCanvasLayoutMode,
  overlayController,
  handleEdgeDoubleClickAction,
  graphCanvasSurfaceActions,
  graphCanvasError,
  graphCanvasLoading,
  graphCreateError,
  graphCreatePendingType,
  graphEmptyStateActions,
  shiftSelectedNodes,
}: MiddleContentProps) {
  const isGraphSurface = activeSurface.kind === "graph";

  const selectedPresentationNodeId = useMemo(() => {
    const selected = graphCanvasNodes.find((node) => node.data.isCanvasSelected);
    return typeof selected?.id === "string" ? selected.id : null;
  }, [graphCanvasNodes]);

  const presentation = usePresentationMode({
    data: graphCanvasData,
    startNodeId: selectedPresentationNodeId,
    entryEnabled: isGraphSurface && !isThreadStackOpen,
    onOpenDocument: (nodeId) => graphCanvasSurfaceActions.handleNodeDoubleClick(nodeId),
    onExit: (lastNodeId) => graphCanvasSurfaceActions.handleNodeClick(lastNodeId),
  });

  if (isThreadStackOpen) {
    return <>{renderCenterDocumentShell(false)}</>;
  }

  const isHome = activeSurface.kind === "home";
  const isInbox = activeSurface.kind === "inbox";
  const isPinned = activeSurface.kind === "pinned";

  return (
    <>
      <div style={isHome ? { flex: "1 1 auto", display: "flex", minHeight: 0 } : { display: "none" }}>
        <HomeSurface
          homeMutationError={homeMutationError}
          showFreshStartGuide={showFreshStartGuide}
          homeDocumentEditorRef={homeDocumentEditorRef}
          homeInlineReferences={homeInlineReferences}
          editorScrollTarget={editorScrollTarget}
          homeFormState={homeFormState}
          actions={homeSurfaceActions}
          searchQuery={searchQuery}
          searchIndex={searchIndex}
        />
      </div>
      {isPinned ? (
        <div className="pinned-surface-outer" style={{ flex: "1 1 auto", display: "flex", minHeight: 0 }}>
          {pinnedSurface}
        </div>
      ) : null}
      {isInbox ? (
        <div className="inbox-surface-outer" style={{ flex: "1 1 auto", display: "flex", minHeight: 0 }}>
          {inboxSurface}
        </div>
      ) : null}
      {!isHome && !isInbox && !isPinned && (
        <div className="graph-canvas-outer">
          {graphCanvasError !== "" ? (
            <div className="detail-empty shell-inner-card">
              <p>Couldn&rsquo;t load this graph&rsquo;s canvas.</p>
            </div>
          ) : graphCanvasLoading ? (
            <div className="skeleton-card">
              <div className="skeleton-graph-canvas">
                <div className="skeleton-line skeleton-line-lg" />
                <div className="skeleton-line skeleton-line-md" />
                <div className="skeleton-node" />
                <div className="skeleton-line skeleton-line-sm" />
                <div className="skeleton-node" />
                <div className="skeleton-node" />
                <div className="skeleton-line skeleton-line-md" />
              </div>
            </div>
          ) : graphCanvasData !== null && graphCanvasData.nodes.length === 0 ? (
            <GraphEmptyState
              selectedGraphPath={selectedGraphPath}
              graphCanvasDragActive={graphCanvasDragActive}
              graphCreateError={graphCreateError}
              graphCreatePendingType={graphCreatePendingType}
              actions={graphEmptyStateActions}
            />
          ) : graphCanvasData === null ? (
            <div className="detail-empty shell-inner-card">
              <p>This graph&rsquo;s canvas isn&rsquo;t ready yet.</p>
            </div>
          ) : (
            <Suspense fallback={<div className="skeleton-card" aria-label="Loading graph canvas" /> }>
              <LazyGraphCanvasSurface
                graphCanvasShellRef={graphCanvasShellRef}
                selectedGraphPath={selectedGraphPath}
                graphCanvasDragActive={graphCanvasDragActive}
                connectingFrom={connectingFrom}
                graphCanvasData={graphCanvasData}
                graphCanvasNodes={graphCanvasNodes}
                viewportRef={viewportRef}
                onViewport={onViewport}
                onApplyNodeChanges={onApplyNodeChanges}
                graphCanvasNodeSearchTerm={graphCanvasNodeSearchTerm}
              graphCanvasNodeSearchHasMatches={graphCanvasNodeSearchHasMatches}
              graphCanvasNodeSearchSelectedIndex={graphCanvasNodeSearchSelectedIndex}
              graphCanvasNodeSearchMatchCount={graphCanvasNodeSearchMatchCount}
              normalizedGraphCanvasNodeSearchTerm={normalizedGraphCanvasNodeSearchTerm}
              graphCanvasResettingLayout={graphCanvasResettingLayout}
              graphCanvasLayoutMode={graphCanvasLayoutMode}
              overlayController={overlayController}
              edgeDoubleClickAction={handleEdgeDoubleClickAction}
              actions={graphCanvasSurfaceActions}
              presentationEnter={presentation.enter}
              shiftSelectedNodes={shiftSelectedNodes}
              />
            </Suspense>
          )}
        </div>
      )}
      <PresentationOverlay
        state={presentation.state}
        nodesById={presentation.nodesById}
        bodies={presentation.bodies}
        onClose={presentation.exit}
        onBack={() => presentation.run({ type: "goBack" })}
        onFollow={() => presentation.run({ type: "followHighlighted" })}
        onRotate={(direction) => presentation.run({ type: "rotateHighlight", direction })}
        onOpen={(nodeId) => graphCanvasSurfaceActions.handleNodeDoubleClick(nodeId)}
      />
    </>
  );
}

export const MiddleContent = memo(MiddleContentComponent);
