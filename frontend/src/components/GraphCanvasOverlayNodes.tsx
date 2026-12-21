import type { CSSProperties, KeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, ArrowUpToLine, Check, File as FileIcon, Download, ExternalLink, Pencil, SquareDashed, X } from "lucide-react";

import { requestJSON } from "../lib/api";
import { canvasViewportWorldRect, cullGraphCanvasNodes, quantizedCanvasCullKey } from "../lib/canvasCulling";
import { useCanvasShellSize } from "../hooks/useCanvasShellSize";
import { graphDirectoryColorHex } from "../lib/graphColors";
import { graphCanvasTypeClassName, graphCanvasTypeLabel, TASK_STATUS_OPTIONS } from "../lib/graphCanvasUtils";
import { graphCanvasOverlayPosition } from "../lib/graphCanvasUtils";
import type { GraphCanvasOverlayActions, GraphCanvasOverlayController } from "./graphCanvasOverlayController";
import type { DocumentResponse, GraphCanvasFlowNodeData } from "../types";
import type { Node } from "@xyflow/react";

export interface GraphCanvasOverlayNodesProps {
  controller: GraphCanvasOverlayController;
  graphCanvasShellRef: RefObject<HTMLDivElement | null>;
}

/** Callbacks shared by every row; identities are stable across renders so the
 * memoized rows only re-render when their per-node inputs change. */
type OverlayNodeRowHandlers = {
  onDraftTitleChange: (nodeId: string, value: string) => void;
  onDraftDescriptionChange: (nodeId: string, value: string) => void;
  commitTitle: (nodeId: string, fallbackTitle: string) => void;
  commitDescription: (nodeId: string, fallbackDescription: string) => void;
  commitContent: (nodeId: string, body: string, baseUpdatedAt?: string) => void;
  handleTitleKeyDown: (event: KeyboardEvent<HTMLInputElement>, nodeId: string, fallbackTitle: string) => void;
  handleDescriptionKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>, nodeId: string, fallbackDescription: string) => void;
  beginResize: (
    event: ReactPointerEvent<HTMLDivElement>,
    nodeId: string,
    width: number,
    height: number,
    horizontal: "left" | "right" | null,
    vertical: "top" | "bottom" | null,
    startPosition: { x: number; y: number },
    zoom?: number,
  ) => void;
  openNodeContextMenu: (event: ReactMouseEvent<HTMLDivElement>, nodeId: string) => void;
};

type OverlayNodeRowProps = {
  node: Node<GraphCanvasFlowNodeData>;
  draftTitle: string | undefined;
  draftDescription: string | undefined;
  isShiftSelected: boolean;
  /** Index within the shift-selection order; -1 when not shift-selected. */
  shiftSelectionIndex: number;
  actions: GraphCanvasOverlayActions;
  handlers: OverlayNodeRowHandlers;
};

/**
 * OverlayNodeRow renders one canvas node's interactive content (drag zone,
 * card, connect handles). It is memoized on content-only props: the viewport
 * transform lives on the wrapper div in GraphCanvasOverlayNodes, so panning,
 * zooming, and dragging other nodes re-render just the cheap wrapper and skip
 * this subtree entirely.
 */
const OverlayNodeRow = memo(function OverlayNodeRow({
  node,
  draftTitle,
  draftDescription,
  isShiftSelected,
  shiftSelectionIndex,
  actions,
  handlers,
}: OverlayNodeRowProps) {
  const {
    onNodePointerDown,
    onHandlePointerDown,
    onNodeStatusChange,
    onNodeBodySave,
  } = actions;
  const graphColor = graphDirectoryColorHex(node.data.graphColor);
  const nodeWidth = node.data.width ?? 288;
  const nodeHeight = node.data.height ?? 176;
  const [contentEditor, setContentEditor] = useState<
    | { status: "loading" }
    | { status: "editing"; body: string; originalBody: string; baseUpdatedAt?: string }
    | { status: "error"; message: string }
    | null
  >(null);
  const isEditingContent = contentEditor !== null;
  const isCircle = node.data.shape === "circle";
  const splitExpandedNode = node.data.isExpanded && !isCircle;
  const nodeStyle = {
    ...(graphColor ? ({ "--graph-node-color": graphColor } as CSSProperties) : {}),
    width: `${nodeWidth}px`,
    height: `${nodeHeight}px`,
    minHeight: `${nodeHeight}px`,
    ...(isEditingContent ? { height: "auto", maxHeight: "560px" } : {}),
    ...(splitExpandedNode ? ({ "--graph-node-core-height": `${node.data.baseHeight}px` } as CSSProperties) : {}),
  } as CSSProperties;
  const draftDescriptionValue = draftDescription ?? node.data.description ?? "";

  const startContentEdit = useCallback(() => {
    setContentEditor({ status: "loading" });
    void requestJSON<DocumentResponse>(`/api/documents/${encodeURIComponent(node.id)}`)
      .then((document) => {
        const body = document.body ?? "";
        setContentEditor({ status: "editing", body, originalBody: body, baseUpdatedAt: document.updatedAt });
      })
      .catch(() => {
        setContentEditor({ status: "error", message: "Could not load node content." });
      });
  }, [node.id]);

  const saveContent = useCallback(() => {
    if (contentEditor !== null && contentEditor.status === "editing" && contentEditor.body !== contentEditor.originalBody) {
      handlers.commitContent(node.id, contentEditor.body, contentEditor.baseUpdatedAt);
    }
    setContentEditor(null);
  }, [contentEditor, handlers, node.id]);

  const contentEditButton = node.data.type === "command" || isCircle ? null : (
    <button
      type="button"
      className="graph-canvas-node-edit-content"
      onClick={(event) => {
        event.stopPropagation();
        startContentEdit();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      aria-label={`Edit content of ${node.data.title}`}
      title="Edit content"
    >
      <Pencil size={12} />
    </button>
  );
  const contentEditorNode = contentEditor === null ? null : (
    <div
      className="graph-canvas-node-content-editor"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {contentEditor.status === "loading" ? (
        <p className="graph-canvas-node-content-status">Loading content…</p>
      ) : null}
      {contentEditor.status === "error" ? (
        <div className="graph-canvas-node-content-status graph-canvas-node-content-status-error" role="alert">
          <span>{contentEditor.message}</span>
          <button type="button" className="graph-canvas-node-content-btn" onClick={() => setContentEditor(null)}>
            Close
          </button>
        </div>
      ) : null}
      {contentEditor.status === "editing" ? (
        <>
          <textarea
            className="graph-canvas-node-content-input"
            value={contentEditor.body}
            onChange={(event) => setContentEditor({ ...contentEditor, body: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setContentEditor(null);
                return;
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                event.stopPropagation();
                saveContent();
              }
            }}
            aria-label={`Content for ${node.data.title}`}
            placeholder="Write the node content…"
            autoFocus
          />
          <div className="graph-canvas-node-content-actions">
            <button type="button" className="graph-canvas-node-content-btn graph-canvas-node-content-btn-primary" onClick={saveContent}>
              <Check size={13} /> Save
            </button>
            <button type="button" className="graph-canvas-node-content-btn" onClick={() => setContentEditor(null)}>
              <X size={13} /> Cancel
            </button>
            <span className="graph-canvas-node-content-hint">Ctrl/Cmd + Enter</span>
          </div>
        </>
      ) : null}
    </div>
  );
  const statusSelect = node.data.type === "task" ? (
    <select
      className={`graph-canvas-node-status graph-canvas-node-status-${(node.data.status || "").toLowerCase()}`}
      value={node.data.status ?? ""}
      onChange={(event) => onNodeStatusChange(node.id, event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      aria-label={`Status for ${node.data.title}`}
    >
      <option value="">No status</option>
      {TASK_STATUS_OPTIONS.map((status) => (
        <option key={status} value={status}>{status}</option>
      ))}
      {(node.data.status ?? "").trim() !== "" && !TASK_STATUS_OPTIONS.includes(node.data.status as (typeof TASK_STATUS_OPTIONS)[number]) ? (
        <option value={node.data.status}>{node.data.status}</option>
      ) : null}
    </select>
  ) : null;
  const scheduleRow = node.data.type === "task" && (node.data.start || node.data.due) ? (
    <div className="graph-canvas-node-schedule">
      {node.data.start ? <span>Start {node.data.start}</span> : null}
      {node.data.due ? <span>Due {node.data.due}</span> : null}
    </div>
  ) : null;
  const graphMeta = (
    <span className="graph-canvas-node-graph">
      {graphColor ? <span className="graph-canvas-node-graph-dot" aria-hidden="true" /> : null}
      <span className="graph-canvas-node-graph-name">{node.data.graph}</span>
    </span>
  );
  const handleCardDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    // Double-click edits the node itself (same as the pencil). Command and
    // circle nodes have no inline content editor, so they keep the old
    // double-click behavior (open the document).
    const target = event.target as HTMLElement | null;
    if (
      isEditingContent ||
      isCircle ||
      node.data.type === "command" ||
      target?.closest(".graph-canvas-node-resize-edge, button, input, textarea, select, a") !== null
    ) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    startContentEdit();
  };
  return (
    <>
      <div
        className="canvas-node-drag-zone"
        onPointerDown={(event) => onNodePointerDown(event, node.id)}
      >
        <article
          className={[
            "graph-canvas-node",
            `graph-canvas-node-${graphCanvasTypeClassName(node.data.type)}`,
            graphColor ? "graph-canvas-node-tinted" : "",
            isCircle ? "graph-canvas-node-circle" : "",
            node.data.isExpanded && !isCircle ? "graph-canvas-node-expanded" : "",
            splitExpandedNode ? "graph-canvas-node-split" : "",
            node.data.isCanvasSelected ? "graph-canvas-node-selected" : "",
            node.data.isPanelDocument ? "graph-canvas-node-panel" : "",
            isEditingContent ? "graph-canvas-node-editing" : "",
          ]
            .filter(Boolean)
            .join(" ")}
          style={nodeStyle}
          onDoubleClick={handleCardDoubleClick}
        >
          {splitExpandedNode ? (
            <>
              <section className="graph-canvas-node-core">
                <div className="graph-canvas-node-topline">
                  <span className="graph-canvas-node-badge">{graphCanvasTypeLabel(node.data.type)}</span>
                  {statusSelect}
                  {contentEditButton}
                </div>
                <input
                  type="text"
                  className="graph-canvas-node-title-input"
                  value={draftTitle ?? node.data.title}
                  placeholder="Untitled"
                  onChange={(event) => handlers.onDraftTitleChange(node.id, event.target.value)}
                  onBlur={() => handlers.commitTitle(node.id, node.data.title ?? "")}
                  onKeyDown={(event) => handlers.handleTitleKeyDown(event, node.id, node.data.title ?? "")}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  aria-label={`Title for ${node.data.title}`}
                />
                <textarea
                  rows={2}
                  className="graph-canvas-node-description-input"
                  value={draftDescriptionValue}
                  placeholder="Add a short description"
                  onChange={(event) => handlers.onDraftDescriptionChange(node.id, event.target.value)}
                  onBlur={() => handlers.commitDescription(node.id, node.data.description ?? "")}
                  onKeyDown={(event) => handlers.handleDescriptionKeyDown(event, node.id, node.data.description ?? "")}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  aria-label={`Description for ${node.data.title}`}
                />
                {node.data.previewKind === "image" && node.data.previewURL ? (
                  <div className="graph-canvas-node-preview graph-canvas-node-preview-image graph-canvas-node-preview-resizable">
                    <img src={node.data.previewURL} alt={node.data.previewName ?? node.data.title} loading="lazy" />
                  </div>
                ) : null}
                {node.data.previewKind === "pdf" && node.data.previewURL ? (
                  <div className="graph-canvas-node-preview graph-canvas-node-preview-file">
                    <span className="graph-canvas-node-preview-file-icon" aria-hidden="true">
                      <FileIcon size={14} />
                    </span>
                    <span className="graph-canvas-node-preview-file-name">{node.data.previewName ?? "PDF document"}</span>
                  </div>
                ) : null}
                {node.data.previewKind === "file" ? (
                  <div className="graph-canvas-node-preview graph-canvas-node-preview-file">
                    <span className="graph-canvas-node-preview-file-icon" aria-hidden="true">
                      <FileIcon size={14} />
                    </span>
                    <span className="graph-canvas-node-preview-file-name">{node.data.previewName ?? "Attached file"}</span>
                  </div>
                ) : null}
                {(node.data.previewKind === "image" || node.data.previewKind === "pdf" || node.data.previewKind === "file") && node.data.previewURL ? (
                  <div className="graph-canvas-node-preview-actions" onClick={(e) => e.stopPropagation()}>
                    {node.data.previewKind === "pdf" && (
                      <button
                        type="button"
                        className="graph-canvas-node-preview-open"
                        onClick={(event) => {
                          event.stopPropagation();
                          window.open(node.data.previewURL, "_blank", "noopener,noreferrer");
                        }}
                        aria-label={`Open PDF ${node.data.previewName ?? node.data.title}`}
                      >
                        <ExternalLink size={12} /> Open PDF
                      </button>
                    )}
                    {(node.data.previewAssetCount ?? 1) <= 1 ? (
                      <a
                        className="graph-canvas-node-preview-open"
                        href={node.data.previewURL}
                        download={node.data.previewName ?? true}
                        onClick={(event) => event.stopPropagation()}
                        aria-label={`Download ${node.data.previewName ?? node.data.title}`}
                      >
                        <Download size={12} /> Download
                      </a>
                    ) : null}
                  </div>
                ) : null}
                <div className="graph-canvas-node-footer">
                  {graphMeta}
                  {scheduleRow}
                </div>
              </section>
              <section
                className={["graph-canvas-node-expansion", contentEditorNode !== null ? "graph-canvas-node-expansion-editing" : ""].filter(Boolean).join(" ")}
                aria-hidden={contentEditorNode === null ? "true" : undefined}
              >
                {contentEditorNode}
              </section>
            </>
          ) : isCircle ? (
            <>
              <div className="graph-canvas-node-topline">
                <span className="graph-canvas-node-badge">{graphCanvasTypeLabel(node.data.type)}</span>
                {statusSelect}
              </div>
              <strong className="graph-canvas-node-title">{node.data.title}</strong>
              {graphMeta}
            </>
          ) : (
            <>
              <div className="graph-canvas-node-topline">
                <span className="graph-canvas-node-badge">{graphCanvasTypeLabel(node.data.type)}</span>
                {statusSelect}
                {contentEditButton}
              </div>
              <strong className="graph-canvas-node-title">{node.data.title}</strong>
              {node.data.previewKind === "image" && node.data.previewURL ? (
                <div className="graph-canvas-node-preview graph-canvas-node-preview-image graph-canvas-node-preview-resizable">
                  <img src={node.data.previewURL} alt={node.data.previewName ?? node.data.title} loading="lazy" />
                </div>
              ) : null}
              {node.data.previewKind === "pdf" && node.data.previewURL ? (
                <div className="graph-canvas-node-preview graph-canvas-node-preview-file">
                  <span className="graph-canvas-node-preview-file-icon" aria-hidden="true">
                    <FileIcon size={14} />
                  </span>
                  <span className="graph-canvas-node-preview-file-name">{node.data.previewName ?? "PDF document"}</span>
                </div>
              ) : null}
              {node.data.previewKind === "file" ? (
                <div className="graph-canvas-node-preview graph-canvas-node-preview-file">
                  <span className="graph-canvas-node-preview-file-icon" aria-hidden="true">
                    <FileIcon size={14} />
                  </span>
                  <span className="graph-canvas-node-preview-file-name">{node.data.previewName ?? "Attached file"}</span>
                </div>
              ) : null}
              <textarea
                rows={2}
                className="graph-canvas-node-description-input"
                value={draftDescriptionValue}
                placeholder="Add a short description"
                onChange={(event) => handlers.onDraftDescriptionChange(node.id, event.target.value)}
                onBlur={() => handlers.commitDescription(node.id, node.data.description ?? "")}
                onKeyDown={(event) => handlers.handleDescriptionKeyDown(event, node.id, node.data.description ?? "")}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                aria-label={`Description for ${node.data.title}`}
              />
              {(node.data.previewKind === "image" || node.data.previewKind === "pdf" || node.data.previewKind === "file") && node.data.previewURL ? (
                <div className="graph-canvas-node-preview-actions" onClick={(e) => e.stopPropagation()}>
                  {node.data.previewKind === "pdf" && (
                    <button
                      type="button"
                      className="graph-canvas-node-preview-open"
                      onClick={(event) => {
                        event.stopPropagation();
                        window.open(node.data.previewURL, "_blank", "noopener,noreferrer");
                      }}
                      aria-label={`Open PDF ${node.data.previewName ?? node.data.title}`}
                    >
                      <ExternalLink size={12} /> Open PDF
                    </button>
                  )}
                  {(node.data.previewAssetCount ?? 1) <= 1 ? (
                    <a
                      className="graph-canvas-node-preview-open"
                      href={node.data.previewURL}
                      download={node.data.previewName ?? true}
                      onClick={(event) => event.stopPropagation()}
                      aria-label={`Download ${node.data.previewName ?? node.data.title}`}
                    >
                      <Download size={12} /> Download
                    </a>
                  ) : null}
                </div>
              ) : null}
              <div className="graph-canvas-node-footer">
                {graphMeta}
                {scheduleRow}
              </div>
            </>
          )}
          {splitExpandedNode ? null : contentEditorNode}
          {node.data.isCanvasSelected ? (
            <>
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-left"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, "left", null, node.position)}
                role="presentation"
              />
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-right"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, "right", null, node.position)}
                role="presentation"
              />
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-top"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, null, "top", node.position)}
                role="presentation"
              />
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-bottom"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, null, "bottom", node.position)}
                role="presentation"
              />
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-corner graph-canvas-node-resize-edge-corner-top-left"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, "left", "top", node.position)}
                role="presentation"
              />
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-corner graph-canvas-node-resize-edge-corner-top-right"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, "right", "top", node.position)}
                role="presentation"
              />
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-corner graph-canvas-node-resize-edge-corner-bottom-left"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, "left", "bottom", node.position)}
                role="presentation"
              />
              <div
                className="graph-canvas-node-resize-edge graph-canvas-node-resize-edge-corner"
                onPointerDown={(event) => handlers.beginResize(event, node.id, nodeWidth, nodeHeight, "right", "bottom", node.position)}
                role="presentation"
              />
            </>
          ) : null}
        </article>
      </div>
      {isShiftSelected && (
        <div className="canvas-selection-badge">{shiftSelectionIndex + 1}</div>
      )}
      {(["top", "right", "bottom", "left"] as const).map((pos) => (
        <div
          key={pos}
          className={`canvas-connect-zone canvas-connect-zone-${pos}`}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => onHandlePointerDown(event, node.id)}
        >
          <div className={`canvas-connect-handle canvas-connect-handle-${pos}`} />
        </div>
      ))}
    </>
  );
});

type OverlayNodeListProps = {
  nodes: Node<GraphCanvasFlowNodeData>[];
  actions: GraphCanvasOverlayActions;
  handlers: OverlayNodeRowHandlers;
  draftTitles: Record<string, string>;
  draftDescriptions: Record<string, string>;
  shiftSelectionIndexById: Map<string, number>;
  connectingTarget: string | null;
  intersectingSet: Set<string>;
  intersectingNodeIds: string[];
  intersectingSourceNodeId: string | null;
  onNodeClick: GraphCanvasOverlayActions["onNodeClick"];
  onNodeDoubleClick: GraphCanvasOverlayActions["onNodeDoubleClick"];
  onNodeContextMenu: (event: ReactMouseEvent<HTMLDivElement>, nodeId: string) => void;
};

/**
 * The card list lives inside one world-space container that carries the
 * viewport transform. Card wrappers therefore only hold their world position,
 * and pan/zoom never rewrites 200 per-card transforms. This component is
 * memoized so those frames skip React work for the cards entirely.
 */
const GraphCanvasOverlayNodeList = memo(function GraphCanvasOverlayNodeList({
  nodes,
  actions,
  handlers,
  draftTitles,
  draftDescriptions,
  shiftSelectionIndexById,
  connectingTarget,
  intersectingSet,
  intersectingNodeIds,
  intersectingSourceNodeId,
  onNodeClick,
  onNodeDoubleClick,
  onNodeContextMenu,
}: OverlayNodeListProps) {
  return (
    <>
      {nodes.map((node) => {
        const position = graphCanvasOverlayPosition(node);
        const shiftSelectionIndex = shiftSelectionIndexById.get(node.id);
        const isShiftSelected = shiftSelectionIndex !== undefined;
        return (
          <div
            key={node.id}
            data-nodeid={node.id}
            className={[
              "graph-canvas-overlay-node",
              isShiftSelected ? "canvas-node-shift-selected" : "",
              connectingTarget === node.id ? "canvas-node-connecting-target" : "",
              intersectingSet.has(node.id) ? "canvas-node-intersecting" : "",
              intersectingSourceNodeId === node.id && intersectingNodeIds.length > 0 ? "canvas-node-intersection-source" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={(event) => onNodeClick(event, node.id)}
            onDoubleClick={(event) => onNodeDoubleClick(event, node.id)}
            onContextMenu={(event) => onNodeContextMenu(event, node.id)}
            style={{
              transform: `translate(${position.x}px, ${position.y}px)`,
              transformOrigin: "top left",
              zIndex: node.data.zIndex ?? 0,
            }}
          >
            <OverlayNodeRow
              node={node}
              draftTitle={draftTitles[node.id]}
              draftDescription={draftDescriptions[node.id]}
              isShiftSelected={isShiftSelected}
              shiftSelectionIndex={isShiftSelected ? shiftSelectionIndex : -1}
              actions={actions}
              handlers={handlers}
            />
          </div>
        );
      })}
    </>
  );
});

export function GraphCanvasOverlayNodes({
  controller,
  graphCanvasShellRef,
}: GraphCanvasOverlayNodesProps) {
  const {
    graphCanvasNodes,
    rfViewport,
    shiftSelectedNodes,
    connectingTarget,
    intersectingNodeIds,
    intersectingSourceNodeId,
  } = controller.state;
  const {
    onNodeClick,
    onNodeDoubleClick,
    onNodeDescriptionSave,
    onNodeTitleSave,
    onNodeBodySave,
    onBringNodeToFront,
    onSendNodeToBack,
    onMerge,
    openNodeContextMenu,
  } = controller.actions;
  const [draftDescriptions, setDraftDescriptions] = useState<Record<string, string>>({});
  const [draftTitles, setDraftTitles] = useState<Record<string, string>>({});

  // Mirror the draft state and the save bridges into refs so the unmount
  // cleanup can commit outstanding edits without depending on stale closures.
  const draftDescriptionsRef = useRef(draftDescriptions);
  draftDescriptionsRef.current = draftDescriptions;
  const draftTitlesRef = useRef(draftTitles);
  draftTitlesRef.current = draftTitles;
  const nodesRef = useRef(graphCanvasNodes);
  nodesRef.current = graphCanvasNodes;
  const saveHandlersRef = useRef({ onNodeDescriptionSave, onNodeTitleSave });
  saveHandlersRef.current = { onNodeDescriptionSave, onNodeTitleSave };

  // Draft title/description values only commit on blur or Enter. If the overlay
  // unmounts while an input is being edited (surface switch, context menu
  // action, tab close), blur never fires and the edit would be lost — commit
  // any outstanding drafts here.
  useEffect(() => {
    return () => {
      for (const [nodeId, draft] of Object.entries(draftTitlesRef.current)) {
        const nextTitle = draft.trim();
        const node = nodesRef.current.find((candidate) => candidate.id === nodeId);
        const currentTitle = (node?.data.title ?? "").trim();
        if (nextTitle !== "" && nextTitle !== currentTitle) {
          saveHandlersRef.current.onNodeTitleSave(nodeId, nextTitle);
        }
      }
      for (const [nodeId, draft] of Object.entries(draftDescriptionsRef.current)) {
        const nextDescription = draft.trim();
        const node = nodesRef.current.find((candidate) => candidate.id === nodeId);
        const currentDescription = (node?.data.description ?? "").trim();
        if (nextDescription !== "" && nextDescription !== currentDescription) {
          saveHandlersRef.current.onNodeDescriptionSave(nodeId, nextDescription);
        }
      }
    };
  }, []);

  // beginResize reads the live zoom from a ref so its identity stays stable
  // (a new callback per viewport frame would re-render every memoized row).
  const rfViewportRef = useRef(rfViewport);
  rfViewportRef.current = rfViewport;

  const handleDraftTitleChange = useCallback((nodeId: string, value: string) => {
    setDraftTitles((current) => ({ ...current, [nodeId]: value }));
  }, []);

  const handleDraftDescriptionChange = useCallback((nodeId: string, value: string) => {
    setDraftDescriptions((current) => ({ ...current, [nodeId]: value }));
  }, []);

  const commitDescription = useCallback((nodeId: string, fallbackDescription: string) => {
    // Read before clearing: the ref mirrors the latest committed render, and
    // the state update below only lands on the next render.
    const draft = draftDescriptionsRef.current[nodeId];
    setDraftDescriptions((current) => {
      if (current[nodeId] === undefined) {
        return current;
      }
      const next = { ...current };
      delete next[nodeId];
      return next;
    });
    if (draft === undefined) {
      return;
    }
    const nextDescription = draft.trim();
    const currentDescription = (fallbackDescription ?? "").trim();
    if (nextDescription !== currentDescription) {
      onNodeDescriptionSave(nodeId, nextDescription);
    }
  }, [onNodeDescriptionSave]);

  const commitTitle = useCallback((nodeId: string, fallbackTitle: string) => {
    const draft = draftTitlesRef.current[nodeId];
    setDraftTitles((current) => {
      if (current[nodeId] === undefined) {
        return current;
      }
      const next = { ...current };
      delete next[nodeId];
      return next;
    });
    if (draft === undefined) return;
    const nextTitle = draft.trim();
    if (nextTitle === "" || nextTitle === (fallbackTitle ?? "").trim()) {
      return;
    }
    onNodeTitleSave(nodeId, nextTitle);
  }, [onNodeTitleSave]);

  const handleDescriptionKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>, nodeId: string, fallbackDescription: string) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDraftDescriptions((current) => {
        const next = { ...current };
        delete next[nodeId];
        return next;
      });
      event.currentTarget.blur();
    }
  }, []);

  const handleTitleKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>, nodeId: string, fallbackTitle: string) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      (event.currentTarget as HTMLInputElement).blur();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDraftTitles((current) => {
        const next = { ...current };
        delete next[nodeId];
        return next;
      });
      (event.currentTarget as HTMLInputElement).blur();
    }
  }, []);

  const beginResize = useCallback((
    event: ReactPointerEvent<HTMLDivElement>,
    nodeId: string,
    width: number,
    height: number,
    horizontal: "left" | "right" | null,
    vertical: "top" | "bottom" | null,
    startPosition: { x: number; y: number },
    zoomOverride?: number,
  ) => {
    event.preventDefault();
    event.stopPropagation();

    const liveViewport = rfViewportRef.current;
    const zoom = zoomOverride ?? (liveViewport.zoom > 0 ? liveViewport.zoom : 1);
    const resizeSessionRef = { current: {
      nodeId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startWidth: width,
      startHeight: height,
      horizontal,
      vertical,
      startPosition,
      zoom,
      minWidth: 132,
      minHeight: 96,
      nextWidth: width,
      nextHeight: height,
      nextPosition: startPosition,
    } };

    const handlePointerMove = (moveEvent: PointerEvent): void => {
      const session = resizeSessionRef.current;

      const deltaX = (moveEvent.clientX - session.startClientX) / session.zoom;
      const deltaY = (moveEvent.clientY - session.startClientY) / session.zoom;
      const nextWidth = session.horizontal === null
        ? session.startWidth
        : Math.max(session.minWidth, Math.round(session.startWidth + (session.horizontal === "left" ? -deltaX : deltaX)));
      const nextHeight = session.vertical === null
        ? session.startHeight
        : Math.max(session.minHeight, Math.round(session.startHeight + (session.vertical === "top" ? -deltaY : deltaY)));
      // Dragging the left or top edge keeps the opposite edge fixed, so the
      // card position moves by the size delta.
      const nextX = session.horizontal === "left"
        ? session.startPosition.x + (session.startWidth - nextWidth)
        : session.startPosition.x;
      const nextY = session.vertical === "top"
        ? session.startPosition.y + (session.startHeight - nextHeight)
        : session.startPosition.y;
      const nextPosition = { x: nextX, y: nextY };
      session.nextWidth = nextWidth;
      session.nextHeight = nextHeight;
      session.nextPosition = nextPosition;
      const positionChanged = nextX !== session.startPosition.x || nextY !== session.startPosition.y;
      controller.actions.onNodeResizePreview(session.nodeId, nextWidth, nextHeight, positionChanged ? nextPosition : undefined);
    };

    const finishResize = (): void => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishResize);
      window.removeEventListener("pointercancel", finishResize as any);

      const session = resizeSessionRef.current;
      const positionChanged = session.nextPosition.x !== session.startPosition.x || session.nextPosition.y !== session.startPosition.y;
      controller.actions.onNodeResizeCommit(session.nodeId, session.nextWidth, session.nextHeight, positionChanged ? session.nextPosition : undefined);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", finishResize);
    window.addEventListener("pointercancel", finishResize as any);
  }, [controller.actions]);

  const handleNodeContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>, nodeId: string) => {
    event.preventDefault();
    event.stopPropagation();
    const shell = graphCanvasShellRef.current;
    if (shell !== null) {
      const rect = shell.getBoundingClientRect();
      openNodeContextMenu(event.clientX - rect.left, event.clientY - rect.top, nodeId);
    } else {
      openNodeContextMenu(event.clientX, event.clientY, nodeId);
    }
  }, [graphCanvasShellRef, openNodeContextMenu]);

  const rowHandlers = useMemo<OverlayNodeRowHandlers>(() => ({
    onDraftTitleChange: handleDraftTitleChange,
    onDraftDescriptionChange: handleDraftDescriptionChange,
    commitTitle,
    commitDescription,
    commitContent: (nodeId, body, baseUpdatedAt) => onNodeBodySave(nodeId, body, baseUpdatedAt),
    handleTitleKeyDown,
    handleDescriptionKeyDown,
        beginResize, openNodeContextMenu: handleNodeContextMenu,
  }), [beginResize, commitDescription, commitTitle, handleDescriptionKeyDown, handleDraftDescriptionChange, handleDraftTitleChange, handleTitleKeyDown, handleNodeContextMenu, onNodeBodySave]);

  // O(1) membership/order lookups per row instead of includes/indexOf scans
  // over the selection arrays (O(n²) across the full node list per render).
  const shiftSelectionIndexById = useMemo(() => {
    const next = new Map<string, number>();
    shiftSelectedNodes.forEach((id, index) => next.set(id, index));
    return next;
  }, [shiftSelectedNodes]);
  const intersectingSet = useMemo(() => new Set(intersectingNodeIds), [intersectingNodeIds]);

  // Off-screen culling: cards outside the viewport (plus a pan margin) are not
  // mounted at all. The controller keeps the full node list because edges,
  // frames and sections still need every position; only this render list shrinks.
  const canvasSize = useCanvasShellSize(graphCanvasShellRef);

  // The cull key is quantized so the visible card list only changes when the
  // viewport leaves a pan/zoom bucket; between buckets the memoized list below
  // skips rendering on viewport frames.
  const cullKey = quantizedCanvasCullKey(rfViewport, canvasSize);
  const renderedGraphCanvasNodes = useMemo(() => {
    if (canvasSize.width <= 0 || canvasSize.height <= 0) {
      return graphCanvasNodes;
    }

    const rect = canvasViewportWorldRect(rfViewport, canvasSize.width, canvasSize.height);
    return cullGraphCanvasNodes(graphCanvasNodes, rect);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasSize.width, canvasSize.height, cullKey, graphCanvasNodes]);

  return (
    <>
      <div
        className="graph-canvas-overlay-world"
        style={{
          transform: `translate(${rfViewport.x}px, ${rfViewport.y}px) scale(${rfViewport.zoom})`,
          transformOrigin: "0 0",
        }}
      >
        <GraphCanvasOverlayNodeList
          nodes={renderedGraphCanvasNodes}
          actions={controller.actions}
          handlers={rowHandlers}
          draftTitles={draftTitles}
          draftDescriptions={draftDescriptions}
          shiftSelectionIndexById={shiftSelectionIndexById}
          connectingTarget={connectingTarget}
          intersectingSet={intersectingSet}
          intersectingNodeIds={intersectingNodeIds}
          intersectingSourceNodeId={intersectingSourceNodeId}
          onNodeClick={onNodeClick}
          onNodeDoubleClick={onNodeDoubleClick}
          onNodeContextMenu={handleNodeContextMenu}
        />
      </div>
      {shiftSelectedNodes.length >= 1 && (
        <div className="canvas-action-bar">
          <span className="canvas-action-bar-count">{shiftSelectedNodes.length} selected</span>
          <button
            type="button"
            className="canvas-action-bar-btn canvas-action-bar-btn-secondary"
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              controller.actions.onCreateSection();
            }}
            aria-label="Create section from selection"
          >
            <SquareDashed size={12} /> Section
          </button>
          {shiftSelectedNodes.length >= 2 && (
            <button
              type="button"
              className="canvas-action-bar-btn"
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              onClick={(event) => {
                event.stopPropagation();
                onMerge();
              }}
            >
              Merge
            </button>
          )}
        </div>
      )}
      {shiftSelectedNodes.length < 2 && controller.state.selectedCanvasNodeId !== "" && intersectingNodeIds.length > 0 && (
        <div className="canvas-action-bar">
          <span className="canvas-action-bar-count">{intersectingNodeIds.length + 1} overlapping</span>
          <button
            type="button"
            className="canvas-action-bar-btn"
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              onBringNodeToFront(controller.state.selectedCanvasNodeId);
            }}
            aria-label="Bring selected node to front"
          >
            <ArrowUpToLine size={12} /> Bring to front
          </button>
          <button
            type="button"
            className="canvas-action-bar-btn"
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              onSendNodeToBack(controller.state.selectedCanvasNodeId);
            }}
            aria-label="Send selected node to back"
          >
            <ArrowDownToLine size={12} /> Send to back
          </button>
        </div>
      )}
    </>
  );
}
