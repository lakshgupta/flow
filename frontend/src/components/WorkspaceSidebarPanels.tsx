import { ArrowLeft, GalleryVerticalEnd } from "lucide-react";
import { memo } from "react";

import { GraphTree } from "./GraphTree";
import { TableOfContents, type TOCItem } from "./TableOfContents";
import { useSidebar } from "./ui/sidebar";
import { Button } from "./ui/button";
import { Label } from "./ui/label";

import type { SidebarNavigationActions } from "../hooks/useSidebarNavigationActions";
import type { GraphTreeAttachmentData, GraphTreeResponse, SurfaceState, WorkspaceResponse } from "../types";

type WorkspaceSelectorPanelProps = {
  workspace: WorkspaceResponse | null;
  switchingWorkspace: boolean;
  actions: SidebarNavigationActions;
};

function WorkspaceSelectorPanelComponent({ workspace, switchingWorkspace, actions }: WorkspaceSelectorPanelProps) {
  if (workspace === null || !workspace.workspaceSelectionEnabled) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2 px-2 pb-2">
      <Label htmlFor="sidebar-workspace-select" className="flex items-center gap-2">
        <GalleryVerticalEnd size={14} />
        <span>Workspace</span>
      </Label>
      <select
        id="sidebar-workspace-select"
        className="h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground"
        value={workspace.workspacePath}
        onChange={(event) => {
          actions.selectWorkspace(event.target.value);
        }}
        disabled={switchingWorkspace}
      >
        {(workspace.workspaces ?? [{ scope: workspace.scope, workspacePath: workspace.workspacePath }]).map((item) => (
          <option key={`${item.scope}:${item.workspacePath}`} value={item.workspacePath}>
            {item.scope === "global" ? `* ${item.workspacePath}` : item.workspacePath}
          </option>
        ))}
      </select>
    </div>
  );
}

export type SidebarView = "content" | "toc";

type GraphTreePanelProps = {
  graphTree: GraphTreeResponse | null;
  activeSurface: SurfaceState;
  selectedDocumentId: string;
  actions: SidebarNavigationActions;
  onReorderGraph?: (sourceGraphPath: string, targetGraphPath: string) => void;
  onReorderFile?: (graphPath: string, sourceFileId: string, targetFileId: string) => void;
  sidebarView?: SidebarView;
  tocItems?: TOCItem[];
  onBackToContent?: () => void;
  onNavigateTOC?: (headingSlug: string) => void;
  onOpenDocumentAttachment?: (documentId: string, graphPath: string, attachment: GraphTreeAttachmentData) => void;
  onShowTOC?: () => void;
  /** Total unfiled notes, shown as a badge on the Inbox row. */
  inboxCount?: number;
  /** Total pinned blocks, shown as a badge on the Pinned row. */
  pinnedCount?: number;
  /** When set, the content tree expands and scrolls to this graph row. */
  revealGraphPath?: string;
  onGraphRevealed?: () => void;
  workspacePath?: string;
};

function SidebarTOCPanel({
  items,
  onBack,
  onNavigate,
}: {
  items: TOCItem[];
  onBack: () => void;
  onNavigate: (headingSlug: string) => void;
}) {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";

  return (
    <aside className="sidebar-toc-view" aria-label="Sidebar index" data-testid="sidebar-toc-view">
      <div className="sidebar-toc-header">
        {/* Only the arrow navigates back; its tooltip says where it goes. */}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="sidebar-toc-back"
          aria-label="To contents"
          title="To contents"
          onClick={onBack}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </Button>
      </div>
      {/* The pane's own title, centred under the arrow rather than sharing its
          row: the surface title above names the document, this names the view. */}
      {collapsed ? null : <p className="sidebar-toc-eyebrow">Index</p>}
      <div className="sidebar-toc-content">
        <TableOfContents items={items} onNavigate={onNavigate} />
      </div>
    </aside>
  );
}

function GraphTreePanelComponent({
  graphTree,
  activeSurface,
  selectedDocumentId,
  actions,
  onReorderGraph,
  onReorderFile,
  sidebarView = "content",
  tocItems = [],
  onBackToContent = () => {},
  onNavigateTOC = () => {},
  onOpenDocumentAttachment = () => {},
  onShowTOC = () => {},
  inboxCount = 0,
  pinnedCount = 0,
  revealGraphPath = "",
  onGraphRevealed,
  workspacePath = "",
}: GraphTreePanelProps) {
  const handleSelectHome = () => {
    if (activeSurface.kind === "home") {
      onShowTOC();
      return;
    }

    actions.selectHome();
  };

  const handleSelectInbox = () => {
    actions.selectInbox();
  };

  const handleSelectPinned = () => {
    actions.selectPinned();
  };

  const handleOpenDocument = (documentId: string, graphPath: string) => {
    if (selectedDocumentId === documentId) {
      onShowTOC();
      return;
    }

    actions.openDocument(documentId, graphPath);
  };

  const graphTreeContent = (
    <GraphTree
      graphTree={graphTree}
      activeSurface={activeSurface}
      selectedDocumentId={selectedDocumentId}
      onSelectHome={handleSelectHome}
      onSelectInbox={handleSelectInbox}
      onSelectPinned={handleSelectPinned}
      inboxCount={inboxCount}
      pinnedCount={pinnedCount}
      onSelectGraph={actions.selectGraph}
      onOpenGraphViolations={actions.openGraphViolations}
      onOpenDocument={handleOpenDocument}
      onOpenDocumentAttachment={onOpenDocumentAttachment}
      onCreateGraph={actions.createGraph}
      onCreateNode={actions.createNode}
      onRenameGraph={actions.renameGraph}
      onRenameNode={actions.renameNode}
      onMoveNode={actions.moveNode}
      onMoveGraph={actions.moveGraph}
      onReorderGraph={onReorderGraph ?? (() => {})}
      onReorderFile={onReorderFile ?? (() => {})}
      onDeleteNode={actions.deleteNode}
      onDeleteGraph={actions.deleteGraph}
      onDownloadGraph={actions.downloadGraph}
      onSetGraphColor={actions.setGraphColor}
      onSetGraphCanvasDisabled={actions.setGraphCanvasDisabled}
      onSetNodeColor={actions.setNodeColor}
      onRebuildIndex={actions.rebuildIndex}
      revealGraphPath={revealGraphPath}
      onGraphRevealed={onGraphRevealed}
      workspacePath={workspacePath}
    />
  );

  return (
    <>
      <div hidden={sidebarView === "toc"} aria-hidden={sidebarView === "toc"}>
        {graphTreeContent}
      </div>
      {sidebarView === "toc" ? (
        <SidebarTOCPanel
          items={tocItems}
          onBack={onBackToContent}
          onNavigate={onNavigateTOC}
        />
      ) : null}
    </>
  );
}

export const WorkspaceSelectorPanel = memo(WorkspaceSelectorPanelComponent);
export const GraphTreePanel = memo(GraphTreePanelComponent);