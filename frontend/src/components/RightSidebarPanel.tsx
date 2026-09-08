import { memo, type RefObject } from "react";

import type { DocumentFormState, DocumentResponse, EdgeTypeViolation, GraphTreeResponse, HomeFormState, SearchResult, SurfaceState } from "../types";
import type { RightRailSearchPanelProps, RightRailCalendarPanelProps, RightRailViolationsPanelProps } from "./RightRailPanels";
import { RightRailSearchPanel, RightRailCalendarPanel, RightRailViolationsPanel } from "./RightRailPanels";
import { DocumentEditorPane, type DocumentEditorPaneActions, type DocumentLinkDetail } from "./DocumentEditorPane";
import { RichTextEditor } from "./editor/RichTextEditor";
import { isDocumentBodyChangeMeaningful } from "../lib/docUtils";
import type { HomeSurfaceActions } from "./HomeSurface";

type RightSidebarPanelProps = {
  rightRailCollapsed: boolean;
  rightRailMaximized: boolean;
  rightPanelTab: string;
  isResizingRight: boolean;
  handleRightSidebarMouseDown: (event: React.MouseEvent<HTMLDivElement>) => void;
  // Home surface
  graphTree: GraphTreeResponse | null;
  homeDocumentEditorRef: RefObject<{ getMarkdown: () => string } | null>;
  homeFormState: HomeFormState;
  homeInlineReferences: GraphTreeResponse["home"]["inlineReferences"];
  homeSurfaceActions: HomeSurfaceActions;
  // Document editor
  hasRightRailDocument: boolean;
  renderCenterDocumentShell: (isMaximizedRightRail: boolean) => React.ReactNode;
  selectedDocument: DocumentResponse | null;
  formState: DocumentFormState;
  panelError: string;
  mutationError: string;
  mutationSuccess: string;
  savingDocument: boolean;
  deletingDocument: boolean;
  selectedDocumentGraphColor: string | undefined;
  selectedDocumentTintStyle: React.CSSProperties | undefined;
  selectedDocumentLinks: { outgoing: DocumentLinkDetail[]; incoming: DocumentLinkDetail[] };
  rightRailDocumentEditorRef: RefObject<{ getMarkdown: () => string } | null>;
  editorScrollTarget: string | null;
  rightRailDocumentActions: DocumentEditorPaneActions;
  // Search
  searchQuery: string;
  /** Run id to adopt as the active run in the command tasks panel. */
  commandRunId?: string;
  searchTagQuery: string;
  searchTitleQuery: string;
  searchDescriptionQuery: string;
  searchContentQuery: string;
  searchError: string;
  hasDeferredSearchFilter: boolean;
  searchResults: SearchResult[];
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  setSearchTagQuery: React.Dispatch<React.SetStateAction<string>>;
  setSearchTitleQuery: React.Dispatch<React.SetStateAction<string>>;
  setSearchDescriptionQuery: React.Dispatch<React.SetStateAction<string>>;
  setSearchContentQuery: React.Dispatch<React.SetStateAction<string>>;
  handleRightRailSearchResultNavigate: (result: SearchResult) => void;
  // Calendar
  calendarDocumentsForDisplay: RightRailCalendarPanelProps["documents"];
  calendarFocusDate: string;
  setCalendarFocusDate: React.Dispatch<React.SetStateAction<string>>;
  handleRightRailCalendarDocumentOpen: (document: RightRailCalendarPanelProps["documents"][0]) => void;
  calendarError: string;
  // Violations
  selectedGraphPath: string;
  graphViolations: EdgeTypeViolation[];
  violationFixableEdgeKeys: Set<string>;
  handleViolationSelect: RightRailViolationsPanelProps["onSelectViolation"];
  handleViolationFix: RightRailViolationsPanelProps["onFixViolation"];
  handleViolationsFixAll: RightRailViolationsPanelProps["onFixAll"];
  handleCloseViolations: RightRailViolationsPanelProps["onClose"];
};

function RightSidebarPanelComponent({
  rightRailCollapsed,
  rightRailMaximized,
  rightPanelTab,
  isResizingRight,
  handleRightSidebarMouseDown,
  graphTree,
  homeDocumentEditorRef,
  homeFormState,
  homeInlineReferences,
  homeSurfaceActions,
  hasRightRailDocument,
  renderCenterDocumentShell,
  selectedDocument,
  formState,
  panelError,
  mutationError,
  mutationSuccess,
  savingDocument,
  deletingDocument,
  selectedDocumentGraphColor,
  selectedDocumentTintStyle,
  selectedDocumentLinks,
  rightRailDocumentEditorRef,
  editorScrollTarget,
  rightRailDocumentActions,
  searchQuery,
  commandRunId = "",
  searchTagQuery,
  searchTitleQuery,
  searchDescriptionQuery,
  searchContentQuery,
  searchError,
  hasDeferredSearchFilter,
  searchResults,
  setSearchQuery,
  setSearchTagQuery,
  setSearchTitleQuery,
  setSearchDescriptionQuery,
  setSearchContentQuery,
  handleRightRailSearchResultNavigate,
  calendarDocumentsForDisplay,
  calendarFocusDate,
  setCalendarFocusDate,
  handleRightRailCalendarDocumentOpen,
  calendarError,
  selectedGraphPath,
  graphViolations,
  violationFixableEdgeKeys,
  handleViolationSelect,
  handleViolationFix,
  handleViolationsFixAll,
  handleCloseViolations,
}: RightSidebarPanelProps) {
  return (
    <aside
      className="app-right-sidebar"
      aria-label="Right pane"
      data-open={rightRailCollapsed ? "false" : "true"}
      data-focus={!rightRailCollapsed && rightRailMaximized ? "true" : "false"}
      style={!rightRailCollapsed && !rightRailMaximized ? { width: "var(--right-sidebar-width)", ...(isResizingRight ? { transition: "none" } : {}) } : undefined}
    >
      {!rightRailCollapsed && !rightRailMaximized && (
        <div className="right-sidebar-resize-handle" onMouseDown={handleRightSidebarMouseDown} />
      )}
      <div className="right-sidebar-panel">
        {!rightRailCollapsed && (rightPanelTab === "home" ? (
          <div className="home-surface">
            <div className="home-document-layout center-document-layout" data-side-panel="hidden" aria-label="Home content layout">
              <div className="center-document-main">
                <RichTextEditor
                  ariaLabel="Home body editor"
                  className="home-editor"
                  inlineReferences={homeInlineReferences}
                  ref={homeDocumentEditorRef}
                  onChange={(value) => {
							if (value !== homeFormState.body) {
								homeSurfaceActions.updateHomeFormField("body", value);
							} else if (isDocumentBodyChangeMeaningful(homeFormState.body, value)) {
									homeSurfaceActions.updateHomeFormField("body", value);
							}
						}}
                  onReferenceOpen={homeSurfaceActions.openInlineReference}
                  onDateOpen={homeSurfaceActions.openDate}
                  onAssetOpenInThread={homeSurfaceActions.openThreadAsset}
                  placeholder="Start writing…"
                  value={homeFormState.body}
                />
              </div>
            </div>
          </div>
        ) : rightPanelTab === "document" && hasRightRailDocument ? (
          rightRailMaximized ? (
            renderCenterDocumentShell(true)
          ) : (
            <DocumentEditorPane
              selectedDocument={selectedDocument}
              formState={formState}
              panelError={panelError}
              mutationError={mutationError}
              mutationSuccess={mutationSuccess}
              savingDocument={savingDocument}
              deletingDocument={deletingDocument}
              isMaximized={rightRailMaximized}
              tintColor={selectedDocumentGraphColor}
              tintStyle={selectedDocumentTintStyle}
              outgoingLinks={selectedDocumentLinks.outgoing}
              incomingLinks={selectedDocumentLinks.incoming}
              rightRailDocumentEditorRef={rightRailDocumentEditorRef}
              editorScrollTarget={editorScrollTarget}
              actions={rightRailDocumentActions}
              commandRunId={commandRunId}
            />
          )
        ) : rightPanelTab === "search" ? (
          <RightRailSearchPanel
            searchQuery={searchQuery}
            searchTagQuery={searchTagQuery}
            searchTitleQuery={searchTitleQuery}
            searchDescriptionQuery={searchDescriptionQuery}
            searchContentQuery={searchContentQuery}
            searchError={searchError}
            hasDeferredSearchFilter={hasDeferredSearchFilter}
            searchResults={searchResults}
            setSearchQuery={setSearchQuery}
            setSearchTagQuery={setSearchTagQuery}
            setSearchTitleQuery={setSearchTitleQuery}
            setSearchDescriptionQuery={setSearchDescriptionQuery}
            setSearchContentQuery={setSearchContentQuery}
            onResultNavigate={handleRightRailSearchResultNavigate}
          />
        ) : rightPanelTab === "calendar" ? (
          <RightRailCalendarPanel
            documents={calendarDocumentsForDisplay}
            selectedDate={calendarFocusDate}
            onDateChange={setCalendarFocusDate}
            onDocumentOpen={handleRightRailCalendarDocumentOpen}
            error={calendarError}
          />
        ) : rightPanelTab === "violations" ? (
          <RightRailViolationsPanel
            graphPath={selectedGraphPath}
            violations={graphViolations}
            fixableEdgeKeys={violationFixableEdgeKeys}
            onFixViolation={handleViolationFix}
            onFixAll={handleViolationsFixAll}
            onSelectViolation={handleViolationSelect}
            onClose={handleCloseViolations}
          />
        ) : null)}
      </div>
    </aside>
  );
}

export const RightSidebarPanel = memo(RightSidebarPanelComponent);
