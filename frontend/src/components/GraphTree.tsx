import { CheckSquare, ChevronDown, ChevronRight, EyeOff, FileText, FolderPlus, Home, Inbox, Layers, Minus, MoreHorizontal, Paintbrush, Paperclip, Pencil, Pin, Plus, Printer, RefreshCw, Terminal, Trash2 } from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "./ui/sidebar";
import { GRAPH_DIRECTORY_COLOR_OPTIONS, graphDirectoryColorHex } from "../lib/graphColors";
import { usePinnedGraphs } from "../lib/usePinnedGraphs";
import { isInboxGraphPath } from "../lib/inbox";
import type { GraphTreeAttachmentData, GraphTreeFileData, GraphTreeNodeData, GraphTreeResponse, SurfaceState } from "../types";

type FileTreeNode = {
  data: GraphTreeNodeData;
  children: FileTreeNode[];
};

type DraggedTreeFile = {
  kind: "file";
  file: GraphTreeFileData;
  sourceGraphPath: string;
};

type DraggedGraph = {
  kind: "graph";
  sourceGraphPath: string;
  sourceDisplayName: string;
};

type DraggedItem = DraggedTreeFile | DraggedGraph;

function buildFileTree(graphs: GraphTreeNodeData[]): FileTreeNode[] {
  const nodeMap = new Map<string, FileTreeNode>();
  for (const g of graphs) {
    nodeMap.set(g.graphPath, { data: g, children: [] });
  }
  const roots: FileTreeNode[] = [];
  for (const g of graphs) {
    const parts = g.graphPath.split("/");
    if (parts.length === 1) {
      roots.push(nodeMap.get(g.graphPath)!);
    } else {
      const parentPath = parts.slice(0, -1).join("/");
      const parent = nodeMap.get(parentPath);
      if (parent) {
        parent.children.push(nodeMap.get(g.graphPath)!);
      } else {
        roots.push(nodeMap.get(g.graphPath)!);
      }
    }
  }
  return roots;
}

function parentGraphPath(graphPath: string): string {
  const idx = graphPath.lastIndexOf("/");
  return idx === -1 ? "" : graphPath.slice(0, idx);
}

function collectGraphFileIds(node: FileTreeNode): string[] {
  const ids: string[] = [];
  const visit = (current: FileTreeNode) => {
    for (const file of current.data.files ?? []) {
      ids.push(file.id);
    }
    for (const child of current.children) {
      visit(child);
    }
  };
  visit(node);
  return ids;
}

type FileTreeRowProps = {
  node: FileTreeNode;
  depth: number;
  activeSurface: SurfaceState;
  selectedDocumentId: string;
  onSelectGraph: (graphName: string) => void;
  onOpenGraphViolations: (graphPath: string) => void;
  onOpenDocument: (documentId: string, graphPath: string) => void;
  onOpenDocumentAttachment: (documentId: string, graphPath: string, attachment: GraphTreeAttachmentData) => void;
  onCreateGraph: (name: string) => void;
  onCreateNode: (graphPath: string, type: "note" | "task" | "command") => void;
  onRenameGraph: (graphPath: string) => void;
  onRenameNode: (documentId: string, fileName: string) => void;
  onMoveNode: (file: GraphTreeFileData, sourceGraphPath: string, targetGraphPath: string) => void;
  onMoveGraph: (sourceGraphPath: string, targetGraphPath: string) => void;
  onReorderGraph?: (sourceGraphPath: string, targetGraphPath: string) => void;
  onReorderFile?: (graphPath: string, sourceFileId: string, targetFileId: string) => void;
  onDeleteNode: (file: GraphTreeFileData, graphPath: string) => void;
  onDeleteGraph: (graphPath: string) => void;
  onDownloadGraph: (graphPath: string) => void;
  onSetGraphColor: (graphPath: string, color: string | null) => void;
  onSetNodeColor: (documentId: string, color: string | null) => void;
  onSetGraphCanvasDisabled: (graphPath: string, disabled: boolean) => void;
  onRebuildIndex: () => void;
  collapsedSet: Set<string>;
  isCollapsed: boolean;
  onToggleCollapse: (path: string) => void;
  isGraphPinned: (path: string) => boolean;
  toggleGraphPin: (path: string) => void;
  draggedItem: DraggedItem | null;
  dropTargetGraphPath: string;
  dropTargetFile: { graphPath: string; fileId: string } | null;
  onDragStartFile: (file: GraphTreeFileData, sourceGraphPath: string) => void;
  onDragStartGraph: (sourceGraphPath: string, sourceDisplayName: string) => void;
  onDragEndItem: () => void;
  onDropTargetGraphPathChange: (graphPath: string) => void;
  onDropTargetFileChange: (target: { graphPath: string; fileId: string } | null) => void;
  onEnsureExpanded: (graphPath: string) => void;
};

function graphRowStyle(color?: string): CSSProperties | undefined {
  const colorHex = graphDirectoryColorHex(color);
  if (!colorHex) {
    return undefined;
  }

  return { "--graph-row-color": colorHex } as CSSProperties;
}

/**
 * GraphViolationBadge shows the persisted edge-type violation count for a graph
 * row at a glance and jumps to that graph's violations sidebar on click. Errors
 * take precedence over warnings (red pill); the full breakdown is available via
 * the tooltip/aria-label.
 */
function GraphViolationBadge({
  graph,
  onOpenViolations,
  contextLabel = "",
}: {
  graph: GraphTreeNodeData;
  onOpenViolations: () => void;
  /** Disambiguates the aria-label when the same graph appears in two sections (Content + Pinned graphs). */
  contextLabel?: string;
}) {
  const errorCount = graph.errorCount ?? 0;
  const warningCount = graph.warningCount ?? 0;
  if (errorCount === 0 && warningCount === 0) {
    return null;
  }

  const errorLabel = `${errorCount} edge-type error${errorCount === 1 ? "" : "s"}`;
  const warningLabel = `${warningCount} warning${warningCount === 1 ? "" : "s"}`;
  const contextSuffix = contextLabel !== "" ? ` (${contextLabel})` : "";
  const label = `${errorLabel}, ${warningLabel} (incl. sub-graphs)`;

  return (
    <button
      type="button"
      className={`graph-tree-violation-badge${errorCount > 0 ? " graph-tree-violation-badge-error" : ""}`}
      title={`Open edge violations for ${graph.displayName}${contextSuffix}: ${label}`}
      aria-label={`Open edge violations for ${graph.displayName}${contextSuffix}: ${label}`}
      onClick={onOpenViolations}
    >
      {errorCount > 0 ? errorCount : warningCount}
    </button>
  );
}

function FileTreeRowComponent({
  node,
  depth,
  activeSurface,
  selectedDocumentId,
  onSelectGraph,
  onOpenGraphViolations,
  onOpenDocument,
  onOpenDocumentAttachment,
  onCreateGraph,
  onCreateNode,
  onRenameGraph,
  onRenameNode,
  onMoveNode,
  onMoveGraph,
  onReorderGraph,
  onReorderFile,
  onDeleteNode,
  onDeleteGraph,
  onDownloadGraph,
  onSetGraphColor,
  onSetNodeColor,
  onSetGraphCanvasDisabled,
  onRebuildIndex,
  collapsedSet,
  isCollapsed,
  onToggleCollapse,
  isGraphPinned,
  toggleGraphPin,
  draggedItem,
  dropTargetGraphPath,
  dropTargetFile,
  onDragStartFile,
  onDragStartGraph,
  onDragEndItem,
  onDropTargetGraphPathChange,
  onDropTargetFileChange,
  onEnsureExpanded,
}: FileTreeRowProps) {
  const isActive = activeSurface.kind === "graph" && activeSurface.graphPath === node.data.graphPath;
  const canvasDisabled = node.data.canvasDisabled === true;
  const isPinned = isGraphPinned(node.data.graphPath);
  const files = node.data.files ?? [];
  const hasChildren = node.children.length > 0;
  const hasExpandableContent = hasChildren || files.length > 0;
  const graphColorStyle = graphRowStyle(node.data.color);
  const isReorderTarget = draggedItem?.kind === "graph"
    && parentGraphPath(draggedItem.sourceGraphPath) === parentGraphPath(node.data.graphPath)
    && draggedItem.sourceGraphPath !== node.data.graphPath
    && dropTargetGraphPath === node.data.graphPath;
  const isDropTarget = draggedItem !== null
    && dropTargetGraphPath === node.data.graphPath
    && !isReorderTarget
    && !(draggedItem.kind === "graph"
      ? (draggedItem.sourceGraphPath === node.data.graphPath
        || node.data.graphPath.startsWith(draggedItem.sourceGraphPath + "/"))
      : draggedItem.sourceGraphPath === node.data.graphPath);
  const [addingSubdir, setAddingSubdir] = useState(false);
  const [subdirName, setSubdirName] = useState("");
  const subdirInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (addingSubdir) {
      subdirInputRef.current?.focus();
    }
  }, [addingSubdir]);

  return (
    <>
      {isReorderTarget && <div className="graph-drop-indicator" aria-hidden="true" style={{ marginLeft: `${depth * 0.5}rem` }} />}
      <SidebarMenuSubItem
        className={`graph-tree-row group ${graphColorStyle ? "graph-tree-row-colored" : ""}${isDropTarget ? " graph-tree-row-drop-target" : ""}`}
        style={{ paddingLeft: `${depth * 0.5}rem`, ...graphColorStyle }}
        data-graph-path={node.data.graphPath}
        draggable
        onDragStart={(event) => {
          if (draggedItem !== null) return;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", node.data.graphPath);
          onDragStartGraph(node.data.graphPath, node.data.displayName);
        }}
        onDragEnd={() => {
          onDragEndItem();
        }}
        onDragEnter={(event) => {
          if (draggedItem === null) return;
          const isSelfDrop = draggedItem.kind === "graph"
            ? (draggedItem.sourceGraphPath === node.data.graphPath || node.data.graphPath.startsWith(draggedItem.sourceGraphPath + "/"))
            : draggedItem.sourceGraphPath === node.data.graphPath;
          if (isSelfDrop) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          onDropTargetGraphPathChange(node.data.graphPath);
        }}
        onDragOver={(event) => {
          if (draggedItem === null) return;
          const isSelfDrop = draggedItem.kind === "graph"
            ? (draggedItem.sourceGraphPath === node.data.graphPath || node.data.graphPath.startsWith(draggedItem.sourceGraphPath + "/"))
            : draggedItem.sourceGraphPath === node.data.graphPath;
          if (isSelfDrop) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          onDropTargetGraphPathChange(node.data.graphPath);
        }}
        onDragLeave={(event) => {
          const relatedTarget = event.relatedTarget;
          if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) {
            return;
          }
          if (dropTargetGraphPath === node.data.graphPath) {
            onDropTargetGraphPathChange("");
          }
        }}
        onDrop={(event) => {
          if (draggedItem === null) return;
          const isSelfDrop = draggedItem.kind === "graph"
            ? (draggedItem.sourceGraphPath === node.data.graphPath || node.data.graphPath.startsWith(draggedItem.sourceGraphPath + "/"))
            : draggedItem.sourceGraphPath === node.data.graphPath;
          if (isSelfDrop) return;
          // Sibling reorder: same parent → reorder instead of nesting.
          if (draggedItem.kind === "graph" && parentGraphPath(draggedItem.sourceGraphPath) === parentGraphPath(node.data.graphPath)) {
            event.preventDefault();
            event.stopPropagation();
            onDropTargetGraphPathChange("");
            onReorderGraph?.(draggedItem.sourceGraphPath, node.data.graphPath);
            onDragEndItem();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          onEnsureExpanded(node.data.graphPath);
          onDropTargetGraphPathChange("");
          if (draggedItem.kind === "file") {
            onMoveNode(draggedItem.file, draggedItem.sourceGraphPath, node.data.graphPath);
          } else {
            onMoveGraph(draggedItem.sourceGraphPath, node.data.graphPath);
          }
          onDragEndItem();
        }}
      >
        {hasExpandableContent ? (
          <button
            type="button"
            className="graph-tree-chevron"
            onClick={() => onToggleCollapse(node.data.graphPath)}
            aria-label={isCollapsed ? "Expand" : "Collapse"}
          >
            {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          </button>
        ) : (
          <span className="graph-tree-chevron-spacer" />
        )}
        <SidebarMenuSubButton
          className={`graph-sub-button${canvasDisabled ? " graph-sub-button-canvas-disabled" : ""}`}
          isActive={isActive && !canvasDisabled}
          onClick={canvasDisabled ? undefined : () => onSelectGraph(node.data.graphPath)}
          type="button"
        >
          <span className="graph-button-labels">
            <strong title={node.data.displayName}>{node.data.displayName}</strong>
            <span className="graph-path" title={node.data.countLabel}>{node.data.countLabel}</span>
          </span>
          {canvasDisabled && <EyeOff size={11} className="graph-canvas-disabled-icon" aria-label="Canvas view disabled" />}
        </SidebarMenuSubButton>
        <GraphViolationBadge graph={node.data} onOpenViolations={() => onOpenGraphViolations(node.data.graphPath)} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="graph-row-menu-btn"
              aria-label={`More actions for ${node.data.displayName}`}
            >
              <MoreHorizontal size={14} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="right">
            <DropdownMenuItem onClick={() => { toggleGraphPin(node.data.graphPath); }}>
              <Pin size={12} className={isPinned ? "fill-current" : ""} />
              {isPinned ? "Unpin graph" : "Pin graph"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => { onRenameGraph(node.data.graphPath); }}>
              <Pencil size={12} />
              Rename
            </DropdownMenuItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <Paintbrush size={12} />
                Color
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup
                  value={node.data.color && node.data.color.trim() !== "" ? node.data.color : "none"}
                  onValueChange={(value) => onSetGraphColor(node.data.graphPath, value === "none" ? null : value)}
                >
                  <DropdownMenuRadioItem value="none">None</DropdownMenuRadioItem>
                  {GRAPH_DIRECTORY_COLOR_OPTIONS.map((option) => (
                    <DropdownMenuRadioItem key={option.id} value={option.id}>
                      <span className="graph-color-swatch" style={{ backgroundColor: option.hex }} aria-hidden="true" />
                      {option.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => { onSetGraphCanvasDisabled(node.data.graphPath, !canvasDisabled); }}>
              <EyeOff size={12} />
              {canvasDisabled ? "Enable canvas view" : "Disable canvas view"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => { setAddingSubdir(true); }}>
              <FolderPlus size={12} />
              Add subdirectory
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => { onCreateNode(node.data.graphPath, "note"); }}>
              <FileText size={12} />
              Add note
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => { onCreateNode(node.data.graphPath, "task"); }}>
              <CheckSquare size={12} />
              Add task
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => { onCreateNode(node.data.graphPath, "command"); }}>
              <Terminal size={12} />
              Add command
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => { onDownloadGraph(node.data.graphPath); }}>
              <Layers size={12} />
              Download as zip
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                const ids = collectGraphFileIds(node);
                if (ids.length > 0) {
                  void import("../lib/exportPdf").then(({ printNodesAsPdf }) =>
                    printNodesAsPdf(ids, node.data.displayName),
                  );
                }
              }}
            >
              <Printer size={12} />
              Export as PDF
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => { onDeleteGraph(node.data.graphPath); }}
            >
              <Trash2 size={12} />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuSubItem>
      {addingSubdir && (
        <li className="graph-add-form" style={{ paddingLeft: `${depth * 0.5 + 0.5}rem` }}>
          <input
            ref={subdirInputRef}
            className="graph-add-input"
            placeholder={`under ${node.data.displayName}/...`}
            value={subdirName}
            onChange={(e) => setSubdirName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && subdirName.trim() !== "") {
                onCreateGraph(`${node.data.graphPath}/${subdirName.trim()}`);
                setSubdirName("");
                setAddingSubdir(false);
              } else if (e.key === "Escape") {
                setSubdirName("");
                setAddingSubdir(false);
              }
            }}
            aria-label="New subdirectory name"
          />
          <button
            type="button"
            className="graph-add-confirm-btn"
            disabled={subdirName.trim() === ""}
            onClick={() => {
              if (subdirName.trim() !== "") {
                onCreateGraph(`${node.data.graphPath}/${subdirName.trim()}`);
                setSubdirName("");
                setAddingSubdir(false);
              }
            }}
            aria-label="Confirm"
          >
            <Plus size={12} />
          </button>
          <button
            type="button"
            className="graph-add-cancel-btn"
            onClick={() => { setSubdirName(""); setAddingSubdir(false); }}
            aria-label="Cancel"
          >✕</button>
        </li>
      )}
      {!isCollapsed &&
        files.map((file) => {
          const isFileReorderTarget =
            dropTargetFile?.graphPath === node.data.graphPath && dropTargetFile?.fileId === file.id;
          return (
            <Fragment key={file.id}>
              {isFileReorderTarget && (
                <div
                  className="graph-drop-indicator"
                  aria-hidden="true"
                  style={{ marginLeft: `${depth * 0.5 + 1.7}rem` }}
                />
              )}
              <SidebarMenuSubItem
                className={`graph-file-row group${draggedItem?.kind === "file" && draggedItem.file.id === file.id ? " graph-file-row-dragging" : ""}`}
                style={{ paddingLeft: `${depth * 0.5 + 1.7}rem` }}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", file.id);
                  onDragStartFile(file, node.data.graphPath);
                }}
                onDragEnd={() => {
                  onDragEndItem();
                }}
                onDragEnter={() => {
                  if (draggedItem?.kind !== "file" || draggedItem.sourceGraphPath !== node.data.graphPath || draggedItem.file.id === file.id) {
                    return;
                  }
                  onDropTargetFileChange({ graphPath: node.data.graphPath, fileId: file.id });
                }}
                onDragOver={(event) => {
                  if (draggedItem?.kind !== "file" || draggedItem.sourceGraphPath !== node.data.graphPath || draggedItem.file.id === file.id) {
                    return;
                  }
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dropTargetFile?.fileId !== file.id) {
                    onDropTargetFileChange({ graphPath: node.data.graphPath, fileId: file.id });
                  }
                }}
                onDragLeave={(event) => {
                  const related = event.relatedTarget;
                  if (related instanceof Node && event.currentTarget.contains(related as Node)) {
                    return;
                  }
                  if (dropTargetFile?.fileId === file.id) {
                    onDropTargetFileChange(null);
                  }
                }}
                onDrop={(event) => {
                  if (draggedItem?.kind !== "file" || draggedItem.sourceGraphPath !== node.data.graphPath || draggedItem.file.id === file.id) {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  onDropTargetFileChange(null);
                  onReorderFile?.(node.data.graphPath, draggedItem.file.id, file.id);
                  onDragEndItem();
                }}
              >
            <SidebarMenuSubButton
              className="graph-file-button"
              isActive={selectedDocumentId === file.id}
              onClick={() => onOpenDocument(file.id, node.data.graphPath)}
              type="button"
            >
              <span className="graph-button-labels">
                <strong title={file.fileName}>{file.fileName}</strong>
              </span>
            </SidebarMenuSubButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="graph-row-menu-btn"
                  aria-label={`More actions for ${file.fileName}`}
                >
                  <MoreHorizontal size={14} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="right">
                <DropdownMenuItem onClick={() => { onRenameNode(file.id, file.fileName); }}>
                  <Pencil size={12} />
                  Rename
                </DropdownMenuItem>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <Paintbrush size={12} />
                    Color
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      value={file.color && file.color.trim() !== "" ? file.color : "none"}
                      onValueChange={(value) => onSetNodeColor(file.id, value === "none" ? null : value)}
                    >
                      <DropdownMenuRadioItem value="none">Graph color</DropdownMenuRadioItem>
                      {GRAPH_DIRECTORY_COLOR_OPTIONS.map((option) => (
                        <DropdownMenuRadioItem key={option.id} value={option.id}>
                          <span className="graph-color-swatch" style={{ backgroundColor: option.hex }} aria-hidden="true" />
                          {option.label}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem
                  onClick={() => {
                    void import("../lib/exportPdf").then(({ printNodesAsPdf }) => printNodesAsPdf([file.id]));
                  }}
                >
                  <Printer size={12} />
                  Export as PDF
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => { onDeleteNode(file, node.data.graphPath); }}
                >
                  <Trash2 size={12} />
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuSubItem>
          {!isCollapsed && (file.attachments ?? []).map((attachment, attachmentIndex) => (
            <SidebarMenuSubItem
              key={`${file.id}:attachment:${attachmentIndex}:${attachment.url}`}
              className="graph-attachment-row"
              style={{ paddingLeft: `${depth * 0.5 + 2.7}rem` }}
            >
              <button
                type="button"
                className="graph-attachment-link"
                title={attachment.name}
                onClick={() => onOpenDocumentAttachment(file.id, node.data.graphPath, attachment)}
              >
                <Paperclip size={11} aria-hidden="true" />
                <span>{attachment.name}</span>
              </button>
            </SidebarMenuSubItem>
          ))}
            </Fragment>
          )
        })}
      {hasChildren &&
        !isCollapsed &&
        node.children.map((child) => (
          <FileTreeRow
                    key={child.data.graphPath}
                    node={child}
                    depth={depth + 1}
                    activeSurface={activeSurface}
                    selectedDocumentId={selectedDocumentId}
                    onSelectGraph={onSelectGraph}
                    onOpenGraphViolations={onOpenGraphViolations}
                    onOpenDocument={onOpenDocument}
                    onOpenDocumentAttachment={onOpenDocumentAttachment}
                    onCreateGraph={onCreateGraph}
                    onCreateNode={onCreateNode}
                    onRenameGraph={onRenameGraph}
                    onRenameNode={onRenameNode}
                    onMoveNode={onMoveNode}
                    onMoveGraph={onMoveGraph}
                    onReorderGraph={onReorderGraph}
                    onReorderFile={onReorderFile}
                    onDeleteNode={onDeleteNode}
                    onDeleteGraph={onDeleteGraph}
                    onDownloadGraph={onDownloadGraph}
                    onSetGraphColor={onSetGraphColor}
                    onSetNodeColor={onSetNodeColor}
                    onSetGraphCanvasDisabled={onSetGraphCanvasDisabled}
                    onRebuildIndex={onRebuildIndex}
                    collapsedSet={collapsedSet}
                    isCollapsed={collapsedSet.has(child.data.graphPath)}
                    onToggleCollapse={onToggleCollapse}
                    isGraphPinned={isGraphPinned}
                    toggleGraphPin={toggleGraphPin}
                    draggedItem={draggedItem}
                    dropTargetGraphPath={dropTargetGraphPath}
                    dropTargetFile={dropTargetFile}
                    onDragStartFile={onDragStartFile}
                    onDragStartGraph={onDragStartGraph}
                    onDragEndItem={onDragEndItem}
                    onDropTargetGraphPathChange={onDropTargetGraphPathChange}
                    onDropTargetFileChange={onDropTargetFileChange}
                    onEnsureExpanded={onEnsureExpanded}
          />
        ))}
    </>
  );
}

export const FileTreeRow = memo(FileTreeRowComponent);

type GraphTreeProps = {
  graphTree: GraphTreeResponse | null;
  activeSurface: SurfaceState;
  selectedDocumentId: string;
  onSelectHome: () => void;
  onSelectInbox?: () => void;
  onSelectPinned?: () => void;
  inboxCount?: number;
  pinnedCount?: number;
  onSelectGraph: (graphName: string) => void;
  onOpenGraphViolations: (graphPath: string) => void;
  onOpenDocument: (documentId: string, graphPath: string) => void;
  onOpenDocumentAttachment?: (documentId: string, graphPath: string, attachment: GraphTreeAttachmentData) => void;
  onCreateGraph: (name: string) => void;
  onCreateNode: (graphPath: string, type: "note" | "task" | "command") => void;
  onRenameGraph: (graphPath: string) => void;
  onRenameNode: (documentId: string, fileName: string) => void;
  onMoveNode: (file: GraphTreeFileData, sourceGraphPath: string, targetGraphPath: string) => void;
  onMoveGraph: (sourceGraphPath: string, targetGraphPath: string) => void;
  onReorderGraph?: (sourceGraphPath: string, targetGraphPath: string) => void;
  onReorderFile?: (graphPath: string, sourceFileId: string, targetFileId: string) => void;
  onDeleteNode: (file: GraphTreeFileData, graphPath: string) => void;
  onDeleteGraph: (graphPath: string) => void;
  onDownloadGraph: (graphPath: string) => void;
  onSetGraphColor: (graphPath: string, color: string | null) => void;
  onSetNodeColor: (documentId: string, color: string | null) => void;
  onSetGraphCanvasDisabled: (graphPath: string, disabled: boolean) => void;
  onRebuildIndex: () => void;
  /** When set, expands the graph (and its ancestors) and scrolls it into view; cleared via onGraphRevealed. */
  revealGraphPath?: string;
  onGraphRevealed?: () => void;
  /** Identity of the workspace the tree belongs to; expansion memory is per workspace. */
  workspacePath?: string;
};

export function GraphTree({ graphTree, activeSurface, selectedDocumentId, onSelectHome, onSelectInbox = () => {}, onSelectPinned = () => {}, inboxCount = 0, pinnedCount = 0, onSelectGraph, onOpenGraphViolations, onOpenDocument, onOpenDocumentAttachment = () => {}, onCreateGraph, onCreateNode, onRenameGraph, onRenameNode, onMoveNode, onMoveGraph, onReorderGraph, onReorderFile, onDeleteNode, onDeleteGraph, onDownloadGraph, onSetGraphColor, onSetNodeColor, onSetGraphCanvasDisabled, onRebuildIndex, revealGraphPath = "", onGraphRevealed, workspacePath = "" }: GraphTreeProps) {
  const { toggleGraphPin, isGraphPinned } = usePinnedGraphs();
  const [contentExpanded, setContentExpanded] = useState(true);
  const [pinnedGraphsExpanded, setPinnedGraphsExpanded] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [newGraphName, setNewGraphName] = useState("");
  const [addingGraph, setAddingGraph] = useState(false);
  const [draggedItem, setDraggedItem] = useState<DraggedItem | null>(null);
  const [dropTargetGraphPath, setDropTargetGraphPath] = useState("");
  const [dropTargetFile, setDropTargetFile] = useState<{ graphPath: string; fileId: string } | null>(null);
  const [isContentRootDropTarget, setIsContentRootDropTarget] = useState(false);
  const newGraphInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const dragScrollRAFRef = useRef<number>(0);
  // Reveal request originating inside this tree (a pinned graph click): the
  // App-level revealGraphPath prop is reserved for external callers (TOC back
  // link), so internal requests use their own state and feed the same effect.
  const [selfRevealGraphPath, setSelfRevealGraphPath] = useState("");
  const activeRevealGraphPath = revealGraphPath !== "" ? revealGraphPath : selfRevealGraphPath;

  useEffect(() => {
    if (addingGraph) {
      newGraphInputRef.current?.focus();
    }
  }, [addingGraph]);

  // Inbox notes are already reachable from the Inbox row; listing the inbox
  // graph again under Content would duplicate the same system storage.
  const allGraphs = useMemo(
    () => (graphTree?.graphs ?? []).filter((graph) => !isInboxGraphPath(graph.graphPath)),
    [graphTree],
  );
  const pinnedGraphs = useMemo(() => allGraphs.filter((g) => isGraphPinned(g.graphPath)), [allGraphs, isGraphPinned]);
  const fileTree = useMemo(() => buildFileTree(allGraphs), [allGraphs]);

  // Graphs start collapsed. Expansion is remembered per workspace, so switching
  // workspaces collapses the new tree instead of inheriting the previous
  // workspace's collapsed paths (which would leave every new graph expanded),
  // and returning to a workspace restores the graphs the writer had opened.
  const expandedGraphsByWorkspaceRef = useRef(new Map<string, Set<string>>());
  const initializedWorkspaceRef = useRef<string | null>(null);
  const knownGraphPathsRef = useRef(new Set<string>());

  const rememberGraphExpansion = useCallback((path: string, expanded: boolean): void => {
    const expandedGraphs = new Set(expandedGraphsByWorkspaceRef.current.get(workspacePath) ?? []);
    if (expanded) expandedGraphs.add(path);
    else expandedGraphs.delete(path);
    expandedGraphsByWorkspaceRef.current.set(workspacePath, expandedGraphs);
  }, [workspacePath]);

  useEffect(() => {
    if (allGraphs.length === 0) return;

    const workspaceChanged = initializedWorkspaceRef.current !== workspacePath;
    if (workspaceChanged) {
      initializedWorkspaceRef.current = workspacePath;
      knownGraphPathsRef.current = new Set();
    }

    const expandedGraphs = expandedGraphsByWorkspaceRef.current.get(workspacePath) ?? new Set<string>();
    const newlyCollapsed: string[] = [];
    for (const graph of allGraphs) {
      if (knownGraphPathsRef.current.has(graph.graphPath)) continue;
      knownGraphPathsRef.current.add(graph.graphPath);
      if (!expandedGraphs.has(graph.graphPath)) newlyCollapsed.push(graph.graphPath);
    }

    if (workspaceChanged) {
      // Rebuild from this workspace's own memory: paths collapsed in the
      // previous workspace must not decide the new tree's default.
      setCollapsed(new Set(allGraphs.map((graph) => graph.graphPath).filter((path) => !expandedGraphs.has(path))));
      return;
    }

    if (newlyCollapsed.length > 0) {
      // Graphs added after the tree was loaded start collapsed too.
      setCollapsed((prev) => {
        const next = new Set(prev);
        for (const path of newlyCollapsed) next.add(path);
        return next;
      });
    }
  }, [allGraphs, workspacePath]);

  // Reveal request (e.g. from the TOC back link or a pinned graph click): expand
  // the target graph and every ancestor, then scroll its row into view once
  // the expanded tree has re-rendered, and report completion so the request
  // is not replayed.
  useEffect(() => {
    if (activeRevealGraphPath === "") return;
    const segments = activeRevealGraphPath.split("/");
    let prefix = "";
    for (const segment of segments) {
      prefix = prefix === "" ? segment : `${prefix}/${segment}`;
      rememberGraphExpansion(prefix, true);
    }
    setCollapsed((prev) => {
      const next = new Set(prev);
      let revealPrefix = "";
      for (const segment of segments) {
        revealPrefix = revealPrefix === "" ? segment : `${revealPrefix}/${segment}`;
        next.delete(revealPrefix);
      }
      return next.size === prev.size ? prev : next;
    });
    let cancelled = false;
    const outerFrame = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (cancelled) return;
        // Prefer the sidebar scroll container; fall back to the document when
        // the tree is rendered outside a full Sidebar shell (tests).
        const container = document.querySelector<HTMLElement>('[data-slot="sidebar-content"]') ?? document;
        const row = container.querySelector<HTMLElement>(`[data-graph-path="${CSS.escape(activeRevealGraphPath)}"]`);
        row?.scrollIntoView({ block: "nearest" });
        onGraphRevealed?.();
        setSelfRevealGraphPath("");
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(outerFrame);
    };
  }, [activeRevealGraphPath, onGraphRevealed, rememberGraphExpansion]);

  function handleToggleCollapse(path: string) {
    const expanded = collapsed.has(path);
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (expanded) next.delete(path);
      else next.add(path);
      return next;
    });
    rememberGraphExpansion(path, expanded);
  }

  function ensureExpanded(path: string): void {
    setCollapsed((prev) => {
      if (!prev.has(path)) {
        return prev;
      }
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
    rememberGraphExpansion(path, true);
  }

  function handleDragStartFile(file: GraphTreeFileData, sourceGraphPath: string): void {
    setDraggedItem({ kind: "file", file, sourceGraphPath });
  }

  function handleDragStartGraph(sourceGraphPath: string, sourceDisplayName: string): void {
    setDraggedItem({ kind: "graph", sourceGraphPath, sourceDisplayName });
    scrollContainerRef.current = document.querySelector<HTMLElement>('[data-slot="sidebar-content"]');
  }

  function handleDragEndItem(): void {
    setDraggedItem(null);
    setDropTargetGraphPath("");
    setDropTargetFile(null);
    setIsContentRootDropTarget(false);
    scrollContainerRef.current = null;
    if (dragScrollRAFRef.current !== 0) {
      cancelAnimationFrame(dragScrollRAFRef.current);
      dragScrollRAFRef.current = 0;
    }
  }

  return (
    <SidebarGroup className="graph-navigation">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            className="graph-button graph-button-home"
            isActive={activeSurface.kind === "home"}
            onClick={onSelectHome}
            type="button"
          >
            <Home size={16} />
            <span className="graph-button-labels">
              <strong>{graphTree?.home.title ?? "Home"}</strong>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>

        <SidebarMenuItem>
          <SidebarMenuButton
            className="graph-button graph-button-inbox"
            isActive={activeSurface.kind === "inbox"}
            onClick={onSelectInbox}
            type="button"
          >
            <Inbox size={16} />
            <span className="graph-button-labels">
              <strong>Inbox</strong>
            </span>
            {inboxCount > 0 && (
              <span className="graph-section-count">{inboxCount}</span>
            )}
          </SidebarMenuButton>
        </SidebarMenuItem>

        <SidebarMenuItem>
          <SidebarMenuButton
            className="graph-button graph-button-pinned"
            isActive={activeSurface.kind === "pinned"}
            onClick={onSelectPinned}
            type="button"
          >
            <Pin size={16} />
            <span className="graph-button-labels">
              <strong>Pinned blocks</strong>
            </span>
            {pinnedCount > 0 && (
              <span className="graph-section-count">{pinnedCount}</span>
            )}
          </SidebarMenuButton>
        </SidebarMenuItem>

        <SidebarMenuItem className="graph-section graph-section-mt">
          <SidebarMenuButton
            className="graph-section-header"
            onClick={() => setPinnedGraphsExpanded((e) => !e)}
            type="button"
          >
            <Pin size={16} />
            <span className="graph-section-title">Pinned graphs</span>
            {pinnedGraphs.length > 0 && (
              <span className="graph-section-count">{pinnedGraphs.length}</span>
            )}
            {pinnedGraphsExpanded ? (
              <Minus className="graph-section-toggle-icon" size={14} />
            ) : (
              <Plus className="graph-section-toggle-icon" size={14} />
            )}
          </SidebarMenuButton>
          {pinnedGraphsExpanded && (
            <SidebarMenuSub className="graph-section-content">
              {pinnedGraphs.length > 0 ? (
                pinnedGraphs.map((graph) => {
                  const isActive =
                    activeSurface.kind === "graph" && activeSurface.graphPath === graph.graphPath;
                  const graphColorStyle = graphRowStyle(graph.color);
                  return (
                    <SidebarMenuSubItem key={graph.graphPath} className={`graph-tree-row group ${graphColorStyle ? "graph-tree-row-colored" : ""}`} style={graphColorStyle}>
                      <SidebarMenuSubButton
                        className="graph-sub-button"
                        isActive={isActive}
                        onClick={() => {
                          onSelectGraph(graph.graphPath);
                          // Also reveal the graph in the Content tree: expand
                          // it (and ancestors) and scroll its row into view.
                          setSelfRevealGraphPath(graph.graphPath);
                        }}
                        type="button"
                      >
                        <span className="graph-button-labels">
                          <strong title={graph.displayName}>{graph.displayName}</strong>
                          <span className="graph-path" title={graph.countLabel}>{graph.countLabel}</span>
                        </span>
                      </SidebarMenuSubButton>
                      <GraphViolationBadge graph={graph} contextLabel="in Pinned graphs" onOpenViolations={() => onOpenGraphViolations(graph.graphPath)} />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className="graph-row-menu-btn"
                            aria-label={`More actions for ${graph.displayName} in Pinned graphs`}
                          >
                            <MoreHorizontal size={14} />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" side="right">
                          <DropdownMenuItem onClick={() => { toggleGraphPin(graph.graphPath); }}>
                            <Pin size={12} />
                            Unpin graph
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </SidebarMenuSubItem>
                  );
                })
              ) : (
                <p className="empty-state-inline graph-section-empty">Pin a graph below to keep it here.</p>
              )}
            </SidebarMenuSub>
          )}
        </SidebarMenuItem>

        <SidebarMenuItem
          className={`graph-section graph-section-mt${isContentRootDropTarget ? " graph-section-content-drop-target" : ""}`}
          onDragEnter={(event) => {
            if (draggedItem?.kind !== "graph") return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setIsContentRootDropTarget(true);
          }}
          onDragOver={(event) => {
            if (draggedItem?.kind !== "graph") return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            const container = scrollContainerRef.current;
            if (!container) return;
            const rect = container.getBoundingClientRect();
            const y = event.clientY;
            const threshold = 60;
            if (y < rect.top + threshold) {
              const factor = 1 - Math.max(0, (y - rect.top) / threshold);
              container.scrollTop -= Math.max(1, 10 * factor);
            } else if (y > rect.bottom - threshold) {
              const factor = 1 - Math.max(0, (rect.bottom - y) / threshold);
              container.scrollTop += Math.max(1, 10 * factor);
            }
          }}
          onDragLeave={(event) => {
            const relatedTarget = event.relatedTarget;
            if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) {
              return;
            }
            setIsContentRootDropTarget(false);
          }}
          onDrop={(event) => {
            if (draggedItem?.kind !== "graph") return;
            event.preventDefault();
            setIsContentRootDropTarget(false);
            const targetPath = draggedItem.sourceDisplayName;
            if (targetPath !== draggedItem.sourceGraphPath) {
              onMoveGraph(draggedItem.sourceGraphPath, "");
            }
            handleDragEndItem();
          }}
        >
          <div className="graph-section-header-row">
            <SidebarMenuButton
              className="graph-section-header"
              onClick={() => setContentExpanded((e) => !e)}
              type="button"
            >
              <Layers size={16} />
              <span className="graph-section-title">Content</span>
              {allGraphs.length > 0 && <span className="graph-section-count">{allGraphs.length}</span>}
              {contentExpanded ? (
                <Minus className="graph-section-toggle-icon" size={14} />
              ) : (
                <Plus className="graph-section-toggle-icon" size={14} />
              )}
            </SidebarMenuButton>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="graph-add-content-btn"
                  aria-label="Content tree actions"
                  title="Content tree actions"
                >
                  <MoreHorizontal size={14} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="bottom" className="min-w-[140px]">
                <DropdownMenuItem onClick={() => { setAddingGraph(true); setContentExpanded(true); }}>
                  <FolderPlus size={12} />
                  Add graph
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => { onRebuildIndex(); }}>
                  <RefreshCw size={12} />
                  Refresh index
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {contentExpanded && (
            <SidebarMenuSub className="graph-section-content">
              {fileTree.length > 0 ? (
                fileTree.map((node) => (
                  <FileTreeRow
                    key={node.data.graphPath}
                    node={node}
                    depth={0}
                    activeSurface={activeSurface}
                    selectedDocumentId={selectedDocumentId}
                    onSelectGraph={onSelectGraph}
                    onOpenGraphViolations={onOpenGraphViolations}
                    onOpenDocument={onOpenDocument}
                    onOpenDocumentAttachment={onOpenDocumentAttachment}
                    onCreateGraph={onCreateGraph}
                    onCreateNode={onCreateNode}
                    onRenameGraph={onRenameGraph}
                    onRenameNode={onRenameNode}
                    onMoveNode={onMoveNode}
                    onMoveGraph={onMoveGraph}
                    onReorderGraph={onReorderGraph}
                    onReorderFile={onReorderFile}
                    onDeleteNode={onDeleteNode}
                    onDeleteGraph={onDeleteGraph}
                    onDownloadGraph={onDownloadGraph}
                    onSetGraphColor={onSetGraphColor}
                    onSetNodeColor={onSetNodeColor}
                    onSetGraphCanvasDisabled={onSetGraphCanvasDisabled}
                    onRebuildIndex={onRebuildIndex}
                    collapsedSet={collapsed}
                    isCollapsed={collapsed.has(node.data.graphPath)}
                    onToggleCollapse={handleToggleCollapse}
                    isGraphPinned={isGraphPinned}
                    toggleGraphPin={toggleGraphPin}
                    draggedItem={draggedItem}
                    dropTargetGraphPath={dropTargetGraphPath}
                    dropTargetFile={dropTargetFile}
                    onDragStartFile={handleDragStartFile}
                    onDragStartGraph={handleDragStartGraph}
                    onDragEndItem={handleDragEndItem}
                    onDropTargetGraphPathChange={setDropTargetGraphPath}
                    onDropTargetFileChange={setDropTargetFile}
                    onEnsureExpanded={ensureExpanded}
                  />
                ))
              ) : (
                <p className="empty-state-inline graph-section-empty">No graphs yet.</p>
              )}
              {addingGraph && (
                <li className="graph-add-form">
                  <input
                    ref={newGraphInputRef}
                    className="graph-add-input"
                    placeholder="e.g. arch or projects/backend"
                    value={newGraphName}
                    onChange={(e) => setNewGraphName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && newGraphName.trim() !== "") {
                        onCreateGraph(newGraphName.trim());
                        setNewGraphName("");
                        setAddingGraph(false);
                      } else if (e.key === "Escape") {
                        setNewGraphName("");
                        setAddingGraph(false);
                      }
                    }}
                    aria-label="New graph name"
                  />
                  <button
                    type="button"
                    className="graph-add-confirm-btn"
                    disabled={newGraphName.trim() === ""}
                    onClick={() => {
                      if (newGraphName.trim() !== "") {
                        onCreateGraph(newGraphName.trim());
                        setNewGraphName("");
                        setAddingGraph(false);
                      }
                    }}
                    aria-label="Confirm"
                  >
                    <Plus size={12} />
                  </button>
                  <button
                    type="button"
                    className="graph-add-cancel-btn"
                    onClick={() => { setNewGraphName(""); setAddingGraph(false); }}
                    aria-label="Cancel"
                  >✕</button>
                </li>
              )}
            </SidebarMenuSub>
          )}
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
