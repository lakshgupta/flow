import {
  useCallback,
  useMemo,
  type MutableRefObject,
} from "react";

import type { DocumentEditorPaneProps } from "../components/DocumentEditorPane";
import type { FlowBlock } from "../blockEditor/markdownCodec";
import type { DocumentFormState, DocumentResponse } from "../types";
import { useLatestRef } from "./useLatestRef";

type UseRightRailDocumentActionsArgs = {
  toggleRightRailMaximized: () => void;
  openDeleteDialogForSelectedDocument: () => void;
  handleCloseContextPanel: () => Promise<void> | void;
  updateFormField: (field: keyof DocumentFormState, value: string) => void;
  updateBlocks: (blocks: FlowBlock[]) => void;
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
  exportSelectedDocumentPdf: () => void;
  handleGraphCanvasFilesDrop: (files: FileList | File[]) => Promise<void> | void;
  handleInspectDocument: (documentId: string, graphPath: string) => void;
  /** Flush pending debounced editor saves to disk (awaited before command runs). */
  flushPendingSaves: () => Promise<void>;
  selectedDocumentRef: MutableRefObject<DocumentResponse | null>;
};

export function useRightRailDocumentActions({
  toggleRightRailMaximized,
  openDeleteDialogForSelectedDocument,
  handleCloseContextPanel,
  updateFormField,
  updateBlocks,
  handleInlineReferenceOpen,
  handleDateOpen,
  openAssetInThreadFromSource,
  setEditorScrollTarget,
  exportSelectedDocumentPdf,
  handleGraphCanvasFilesDrop,
  handleInspectDocument,
  flushPendingSaves,
  selectedDocumentRef,
}: UseRightRailDocumentActionsArgs): DocumentEditorPaneProps["actions"] {
  const actionRefs = useLatestRef({
    toggleRightRailMaximized,
    openDeleteDialogForSelectedDocument,
    handleCloseContextPanel,
    updateFormField,
    updateBlocks,
    handleInlineReferenceOpen,
    handleDateOpen,
    openAssetInThreadFromSource,
    setEditorScrollTarget,
  exportSelectedDocumentPdf,
    handleGraphCanvasFilesDrop,
    handleInspectDocument,
    flushPendingSaves,
  });

  const handleRightRailDocumentToggleMaximize = useCallback(() => {
    actionRefs.current.toggleRightRailMaximized();
  }, []);

  const handleRightRailDocumentOpenDeleteDialog = useCallback(() => {
    actionRefs.current.openDeleteDialogForSelectedDocument();
  }, []);

  const handleRightRailDocumentClose = useCallback(() => {
    void actionRefs.current.handleCloseContextPanel();
  }, []);

  const handleRightRailDocumentExportPdf = useCallback(() => {
    actionRefs.current.exportSelectedDocumentPdf();
  }, []);

  const handleRightRailDocumentFormFieldChange = useCallback((field: keyof DocumentFormState, value: string) => {
    actionRefs.current.updateFormField(field, value);
  }, []);

  const handleRightRailDocumentBlocksChange = useCallback((blocks: FlowBlock[]) => {
    actionRefs.current.updateBlocks(blocks);
  }, []);

  const handleRightRailDocumentInlineReferenceOpen = useCallback((_documentId: string, _graphPath: string) => {
    // References are only navigable in thread/expanded mode, not in the compact right-rail view.
  }, []);

  const handleRightRailDocumentDateOpen = useCallback((date: string) => {
    actionRefs.current.handleDateOpen(date);
  }, []);

  const handleRightRailDocumentAssetOpen = useCallback((assetHref: string, assetName: string, kind: "pdf" | "text") => {
    const currentDocument = selectedDocumentRef.current;
    if (currentDocument === null) {
      return;
    }
    void actionRefs.current.openAssetInThreadFromSource(currentDocument.id, currentDocument.graph, assetHref, assetName, kind);
  }, [selectedDocumentRef]);

  const handleRightRailDocumentClearEditorScrollTarget = useCallback(() => {
    actionRefs.current.setEditorScrollTarget(null);
  }, []);

  const handleRightRailDocumentFilesDrop = useCallback((files: FileList | File[]) => {
    void actionRefs.current.handleGraphCanvasFilesDrop(files);
  }, []);

  const handleRightRailDocumentFlushPendingSaves = useCallback(() => actionRefs.current.flushPendingSaves(), []);

  const handleRightRailDocumentInspect = useCallback((documentId: string, graphPath: string) => {
    actionRefs.current.handleInspectDocument(documentId, graphPath);
  }, []);

  return useMemo(() => ({
    toggleMaximize: handleRightRailDocumentToggleMaximize,
    openDeleteDialog: handleRightRailDocumentOpenDeleteDialog,
    closeDocument: handleRightRailDocumentClose,
    updateFormField: handleRightRailDocumentFormFieldChange,
    updateBlocks: handleRightRailDocumentBlocksChange,
    openInlineReference: handleRightRailDocumentInlineReferenceOpen,
    openDate: handleRightRailDocumentDateOpen,
    openThreadAsset: handleRightRailDocumentAssetOpen,
    clearEditorScrollTarget: handleRightRailDocumentClearEditorScrollTarget,
    exportPdf: handleRightRailDocumentExportPdf,
    handleFilesDrop: handleRightRailDocumentFilesDrop,
    inspectDocument: handleRightRailDocumentInspect,
    flushPendingSaves: handleRightRailDocumentFlushPendingSaves,
  }), [
    handleRightRailDocumentAssetOpen,
    handleRightRailDocumentBlocksChange,
    handleRightRailDocumentClearEditorScrollTarget,
    handleRightRailDocumentExportPdf,
    handleRightRailDocumentClose,
    handleRightRailDocumentDateOpen,
    handleRightRailDocumentFilesDrop,
    handleRightRailDocumentFlushPendingSaves,
    handleRightRailDocumentFormFieldChange,
    handleRightRailDocumentInlineReferenceOpen,
    handleRightRailDocumentInspect,
    handleRightRailDocumentOpenDeleteDialog,
    handleRightRailDocumentToggleMaximize,
  ]);
}