import { useCallback, useMemo, type MouseEvent as ReactMouseEvent } from "react";

import type { FlowBlock } from "../blockEditor/markdownCodec";
import type { ThreadPanelStackProps } from "../components/ThreadPanels";
import type { DocumentFormState, HomeFormState } from "../types";
import { useLatestRef } from "./useLatestRef";

type UseThreadPanelActionsArgs = {
  activateThreadDocument: (documentId: string, graphPath: string) => Promise<void> | void;
  toggleThreadExpanded: () => void;
  togglePanelExpandMode: (documentId: string) => void;
  moveThreadFocus: (delta: number) => void;
  toggleRightRailMaximized: () => void;
  closeDocumentThreadFrom: (index: number) => Promise<void> | void;
  updateHomeFormField: (field: keyof HomeFormState, value: string) => void;
  updateHomeBlocks: (blocks: FlowBlock[]) => void;
  handleInlineReferenceOpen: (
    sourceDocumentId: string,
    documentId: string,
    graphPath: string,
    openMode: "center" | "right-rail",
  ) => Promise<void> | void;
  handleDateOpen: (date: string) => void;
  openAssetInThreadFromSource: (
    sourceDocumentId: string,
    graphPath: string,
    assetHref: string,
    assetName: string,
    kind: "pdf" | "text",
  ) => Promise<void> | void;
  setEditorScrollTarget: (target: string | null) => void;
  updateFormField: (field: keyof DocumentFormState, value: string) => void;
  updateThreadFormField: (documentId: string, field: keyof DocumentFormState, value: string) => void;
  updateThreadFormBlocks: (documentId: string, blocks: FlowBlock[]) => void;
  saveThreadDocument: (documentId: string) => void;
  /** Flush every pending editor save (debounced emits + autosave timers) to
   *  disk. Awaited before command runs so the backend executes what the user
   *  sees, not the last autosaved snapshot. */
  flushPendingSaves: () => Promise<void>;
  setThreadPanelSavePending: (documentId: string, pending: boolean) => void;
  toggleCenterDocumentSidePanel: (mode: "properties") => void;
  addOutgoingLink: (nodeId: string) => void;
  removeOutgoingLink: (nodeId: string) => void;
  updateEditableLinkDetail: (nodeId: string, field: "linkType" | "context", value: string) => void;
  beginThreadPanelResize: (event: ReactMouseEvent<HTMLDivElement>, panelElement: HTMLElement | null, panelKey: string) => void;
  resetThreadPanelWidth: (panelKey: string) => void;
  registerThreadPanelEditor: (documentId: string, getMarkdown: () => string, getBlocks: () => FlowBlock[]) => void;
  unregisterThreadPanelEditor: (documentId: string) => void;
  /** Re-fetch one thread panel's document so the panel reflects the Output
   *  section the backend persisted after a command run finished. */
  refreshThreadDocument: (documentId: string) => void;
  exportSelectedDocumentPdf: () => void;
};

export function useThreadPanelActions({
  activateThreadDocument,
  toggleThreadExpanded,
  togglePanelExpandMode,
  moveThreadFocus,
  toggleRightRailMaximized,
  closeDocumentThreadFrom,
  updateHomeFormField,
  updateHomeBlocks,
  handleInlineReferenceOpen,
  handleDateOpen,
  openAssetInThreadFromSource,
  setEditorScrollTarget,
  updateFormField,
  updateThreadFormField,
  updateThreadFormBlocks,
  saveThreadDocument,
  flushPendingSaves,
  setThreadPanelSavePending,
  toggleCenterDocumentSidePanel,
  addOutgoingLink,
  removeOutgoingLink,
  updateEditableLinkDetail,
  beginThreadPanelResize,
  resetThreadPanelWidth,
  registerThreadPanelEditor,
  unregisterThreadPanelEditor,
  refreshThreadDocument,
  exportSelectedDocumentPdf,
}: UseThreadPanelActionsArgs): ThreadPanelStackProps["actions"] {
  const actionRefs = useLatestRef<UseThreadPanelActionsArgs>({
    activateThreadDocument,
    toggleThreadExpanded,
    togglePanelExpandMode,
    moveThreadFocus,
    toggleRightRailMaximized,
    closeDocumentThreadFrom,
    updateHomeFormField,
    updateHomeBlocks,
    handleInlineReferenceOpen,
    handleDateOpen,
    openAssetInThreadFromSource,
    setEditorScrollTarget,
    updateFormField,
    updateThreadFormField,
    updateThreadFormBlocks,
    saveThreadDocument,
    flushPendingSaves,
    setThreadPanelSavePending,
    toggleCenterDocumentSidePanel,
    addOutgoingLink,
    removeOutgoingLink,
    updateEditableLinkDetail,
    beginThreadPanelResize,
    resetThreadPanelWidth,
    registerThreadPanelEditor,
    unregisterThreadPanelEditor,
    refreshThreadDocument,
    exportSelectedDocumentPdf,
  });

  const handleThreadPanelActivate = useCallback((documentId: string, graphPath: string) => {
    void actionRefs.current.activateThreadDocument(documentId, graphPath);
  }, []);

  const handleThreadExpandedToggle = useCallback(() => {
    actionRefs.current.toggleThreadExpanded();
  }, []);

  const handlePanelExpandModeToggle = useCallback((documentId: string) => {
    actionRefs.current.togglePanelExpandMode(documentId);
  }, []);

  const handleThreadFocusMove = useCallback((delta: number) => {
    actionRefs.current.moveThreadFocus(delta);
  }, []);

  const handleRightRailMinimize = useCallback(() => {
    actionRefs.current.toggleRightRailMaximized();
  }, []);

  const handleThreadCloseFrom = useCallback((index: number) => {
    void actionRefs.current.closeDocumentThreadFrom(index);
  }, []);

  const handleThreadHomeFormFieldChange = useCallback((field: keyof HomeFormState, value: string) => {
    actionRefs.current.updateHomeFormField(field, value);
  }, []);

  const handleThreadInlineReferenceOpen = useCallback((sourceDocumentId: string, documentId: string, graphPath: string) => {
    void actionRefs.current.handleInlineReferenceOpen(sourceDocumentId, documentId, graphPath, "center");
  }, []);

  const handleThreadDateOpen = useCallback((date: string) => {
    actionRefs.current.handleDateOpen(date);
  }, []);

  const handleThreadAssetOpen = useCallback((sourceDocumentId: string, graphPath: string, assetHref: string, assetName: string, kind: "pdf" | "text") => {
    void actionRefs.current.openAssetInThreadFromSource(sourceDocumentId, graphPath, assetHref, assetName, kind);
  }, []);

  const handleThreadClearEditorScrollTarget = useCallback(() => {
    actionRefs.current.setEditorScrollTarget(null);
  }, []);

  const handleThreadFormFieldChange = useCallback((field: keyof DocumentFormState, value: string) => {
    actionRefs.current.updateFormField(field, value);
  }, []);

  const handleThreadPanelFieldChange = useCallback((documentId: string, field: keyof DocumentFormState, value: string) => {
    actionRefs.current.updateThreadFormField(documentId, field, value);
  }, []);

  const handleThreadPanelBlocksChange = useCallback((documentId: string, blocks: FlowBlock[]) => {
    actionRefs.current.updateThreadFormBlocks(documentId, blocks);
  }, []);

  const handleThreadHomeBlocksChange = useCallback((blocks: FlowBlock[]) => {
    actionRefs.current.updateHomeBlocks(blocks);
  }, []);

  const handleThreadPanelSave = useCallback((documentId: string) => {
    actionRefs.current.saveThreadDocument(documentId);
  }, []);

  const handleThreadPanelSavePending = useCallback((documentId: string, pending: boolean) => {
    actionRefs.current.setThreadPanelSavePending(documentId, pending);
  }, []);

  const handleFlushPendingSaves = useCallback(() => actionRefs.current.flushPendingSaves(), []);

  const handleThreadCenterDocumentSidePanelToggle = useCallback((mode: "properties") => {
    actionRefs.current.toggleCenterDocumentSidePanel(mode);
  }, []);

  const handleThreadAddOutgoingLink = useCallback((nodeId: string) => {
    actionRefs.current.addOutgoingLink(nodeId);
  }, []);

  const handleThreadRemoveOutgoingLink = useCallback((nodeId: string) => {
    actionRefs.current.removeOutgoingLink(nodeId);
  }, []);

  const handleThreadUpdateLinkDetail = useCallback((nodeId: string, field: "linkType" | "context", value: string) => {
    actionRefs.current.updateEditableLinkDetail(nodeId, field, value);
  }, []);

  const handleThreadPanelResizeMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>, panelKey: string) => {
    const panelElement = event.currentTarget.closest(".thread-panel");
    actionRefs.current.beginThreadPanelResize(event, panelElement instanceof HTMLElement ? panelElement : null, panelKey);
  }, []);

  const handleResetThreadPanelWidth = useCallback((panelKey: string) => {
    actionRefs.current.resetThreadPanelWidth(panelKey);
  }, []);

  const handleRegisterThreadPanelEditor = useCallback((documentId: string, getMarkdown: () => string, getBlocks: () => FlowBlock[]) => {
    actionRefs.current.registerThreadPanelEditor(documentId, getMarkdown, getBlocks);
  }, []);

  const handleUnregisterThreadPanelEditor = useCallback((documentId: string) => {
    actionRefs.current.unregisterThreadPanelEditor(documentId);
  }, []);

  const handleRefreshThreadDocument = useCallback((documentId: string) => {
    actionRefs.current.refreshThreadDocument(documentId);
  }, []);

  const handleThreadPanelExportPdf = useCallback(() => {
    actionRefs.current.exportSelectedDocumentPdf();
  }, []);

  return useMemo(() => ({
    activateThreadDocument: handleThreadPanelActivate,
    toggleThreadExpanded: handleThreadExpandedToggle,
    togglePanelExpandMode: handlePanelExpandModeToggle,
    moveThreadFocus: handleThreadFocusMove,
    minimizeRightRail: handleRightRailMinimize,
    closeDocumentThreadFrom: handleThreadCloseFrom,
    updateHomeFormField: handleThreadHomeFormFieldChange,
    updateHomeBlocks: handleThreadHomeBlocksChange,
    openInlineReference: handleThreadInlineReferenceOpen,
    openDate: handleThreadDateOpen,
    openThreadAsset: handleThreadAssetOpen,
    clearEditorScrollTarget: handleThreadClearEditorScrollTarget,
    updateFormField: handleThreadFormFieldChange,
    updateThreadFormField: handleThreadPanelFieldChange,
    updateThreadBlocks: handleThreadPanelBlocksChange,
    saveThreadDocument: handleThreadPanelSave,
    flushPendingSaves: handleFlushPendingSaves,
    setThreadPanelSavePending: handleThreadPanelSavePending,
    toggleCenterDocumentSidePanel: handleThreadCenterDocumentSidePanelToggle,
    addOutgoingLink: handleThreadAddOutgoingLink,
    removeOutgoingLink: handleThreadRemoveOutgoingLink,
    updateLinkDetail: handleThreadUpdateLinkDetail,
    beginThreadPanelResize: handleThreadPanelResizeMouseDown,
    resetThreadPanelWidth: handleResetThreadPanelWidth,
    registerThreadPanelEditor: handleRegisterThreadPanelEditor,
    unregisterThreadPanelEditor: handleUnregisterThreadPanelEditor,
    refreshThreadDocument: handleRefreshThreadDocument,
    exportPdf: handleThreadPanelExportPdf,
  }), [
    handleRefreshThreadDocument,
    handleRightRailMinimize,
    handleThreadAddOutgoingLink,
    handleThreadAssetOpen,
    handleThreadCenterDocumentSidePanelToggle,
    handleThreadClearEditorScrollTarget,
    handleThreadCloseFrom,
    handleThreadDateOpen,
    handleThreadExpandedToggle,
    handlePanelExpandModeToggle,
    handleThreadFocusMove,
    handleThreadFormFieldChange,
    handleThreadPanelBlocksChange,
    handleThreadHomeBlocksChange,
    handleThreadPanelFieldChange,
    handleThreadPanelSave,
    handleFlushPendingSaves,
    handleThreadPanelSavePending,
    handleThreadHomeFormFieldChange,
    handleThreadInlineReferenceOpen,
    handleThreadPanelActivate,
    handleThreadPanelResizeMouseDown,
    handleThreadRemoveOutgoingLink,
    handleResetThreadPanelWidth,
    handleRegisterThreadPanelEditor,
    handleThreadUpdateLinkDetail,
    handleUnregisterThreadPanelEditor,
    handleThreadPanelExportPdf,
  ]);
}