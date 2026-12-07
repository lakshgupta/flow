import { useCallback, useMemo } from "react";

import type { GraphTreeFileData } from "../types";
import { useLatestRef } from "./useLatestRef";

export type SidebarNavigationActions = {
  selectWorkspace: (workspacePath: string) => void;
  selectHome: () => void;
  selectInbox: () => void;
  selectPinned: () => void;
  selectGraph: (graphPath: string) => void;
  openGraphViolations: (graphPath: string) => void;
  openDocument: (documentId: string, graphPath: string) => void;
  createGraph: (name: string) => void;
  createNode: (graphPath: string, type: "note" | "task" | "command") => void;
  renameGraph: (graphPath: string) => void;
  renameNode: (documentId: string, fileName: string) => void;
  moveNode: (file: GraphTreeFileData, sourceGraphPath: string, targetGraphPath: string) => void;
  moveGraph: (sourceGraphPath: string, targetGraphPath: string) => void;
  deleteNode: (file: GraphTreeFileData, graphPath: string) => void;
  deleteGraph: (graphPath: string) => void;
  downloadGraph: (graphPath: string) => void;
  setGraphColor: (graphPath: string, color: string | null) => void;
  setGraphCanvasDisabled: (graphPath: string, disabled: boolean) => void;
  setNodeColor: (documentId: string, color: string | null) => void;
  rebuildIndex: () => void;
};

type UseSidebarNavigationActionsArgs = {
  handleWorkspaceSelection: (workspacePath: string) => Promise<void> | void;
  handleSelectHome: () => Promise<void> | void;
  handleSelectInbox: () => Promise<void> | void;
  handleSelectPinned: () => Promise<void> | void;
  handleSelectGraph: (graphPath: string) => Promise<void> | void;
  handleOpenGraphViolations: (graphPath: string) => Promise<void> | void;
  handleSelectDocument: (documentId: string, graphPath: string) => void;
  handleSidebarCreateGraph: (name: string) => Promise<void> | void;
  handleSidebarCreateNode: (graphPath: string, type: "note" | "task" | "command") => void;
  handleSidebarRenameGraph: (graphPath: string) => void;
  handleSidebarRenameNode: (documentId: string, fileName: string) => void;
  handleSidebarMoveNode: (file: GraphTreeFileData, sourceGraphPath: string, targetGraphPath: string) => Promise<void> | void;
  handleSidebarMoveGraph: (sourceGraphPath: string, targetGraphPath: string) => Promise<void> | void;
  handleSidebarDeleteNode: (file: GraphTreeFileData, graphPath: string) => void;
  handleSidebarDeleteGraph: (graphPath: string) => Promise<void> | void;
  handleSidebarDownloadGraph: (graphPath: string) => Promise<void> | void;
  handleSidebarSetGraphColor: (graphPath: string, color: string | null) => Promise<void> | void;
  handleSidebarSetGraphCanvasDisabled: (graphPath: string, disabled: boolean) => Promise<void> | void;
  handleSidebarSetNodeColor: (documentId: string, color: string | null) => Promise<void> | void;
  handleSidebarRebuildIndex: () => Promise<void> | void;
};

export function useSidebarNavigationActions({
  handleWorkspaceSelection,
  handleSelectHome,
  handleSelectInbox,
  handleSelectPinned,
  handleSelectGraph,
  handleOpenGraphViolations,
  handleSelectDocument,
  handleSidebarCreateGraph,
  handleSidebarCreateNode,
  handleSidebarRenameGraph,
  handleSidebarRenameNode,
  handleSidebarMoveNode,
  handleSidebarMoveGraph,
  handleSidebarDeleteNode,
  handleSidebarDeleteGraph,
  handleSidebarDownloadGraph,
  handleSidebarSetGraphColor,
  handleSidebarSetGraphCanvasDisabled,
  handleSidebarSetNodeColor,
  handleSidebarRebuildIndex,
}: UseSidebarNavigationActionsArgs): SidebarNavigationActions {
  const actionRefs = useLatestRef<UseSidebarNavigationActionsArgs>({
    handleWorkspaceSelection,
    handleSelectHome,
    handleSelectInbox,
    handleSelectPinned,
    handleSelectGraph,
    handleOpenGraphViolations,
    handleSelectDocument,
    handleSidebarCreateGraph,
    handleSidebarCreateNode,
    handleSidebarRenameGraph,
    handleSidebarRenameNode,
    handleSidebarMoveNode,
    handleSidebarMoveGraph,
    handleSidebarDeleteNode,
    handleSidebarDeleteGraph,
    handleSidebarDownloadGraph,
    handleSidebarSetGraphColor,
    handleSidebarSetGraphCanvasDisabled,
    handleSidebarSetNodeColor,
    handleSidebarRebuildIndex,
  });

  const selectWorkspace = useCallback((workspacePath: string) => {
    void actionRefs.current.handleWorkspaceSelection(workspacePath);
  }, []);

  const selectHome = useCallback(() => {
    void actionRefs.current.handleSelectHome();
  }, []);

  const selectInbox = useCallback(() => {
    void actionRefs.current.handleSelectInbox();
  }, []);

  const selectPinned = useCallback(() => {
    void actionRefs.current.handleSelectPinned();
  }, []);

  const selectGraph = useCallback((graphPath: string) => {
    void actionRefs.current.handleSelectGraph(graphPath);
  }, []);

  const openGraphViolations = useCallback((graphPath: string) => {
    void actionRefs.current.handleOpenGraphViolations(graphPath);
  }, []);

  const openDocument = useCallback((documentId: string, graphPath: string) => {
    actionRefs.current.handleSelectDocument(documentId, graphPath);
  }, []);

  const createGraph = useCallback((name: string) => {
    void actionRefs.current.handleSidebarCreateGraph(name);
  }, []);

  const createNode = useCallback((graphPath: string, type: "note" | "task" | "command") => {
    actionRefs.current.handleSidebarCreateNode(graphPath, type);
  }, []);

  const renameGraph = useCallback((graphPath: string) => {
    actionRefs.current.handleSidebarRenameGraph(graphPath);
  }, []);

  const renameNode = useCallback((documentId: string, fileName: string) => {
    actionRefs.current.handleSidebarRenameNode(documentId, fileName);
  }, []);

  const moveNode = useCallback((file: GraphTreeFileData, sourceGraphPath: string, targetGraphPath: string) => {
    void actionRefs.current.handleSidebarMoveNode(file, sourceGraphPath, targetGraphPath);
  }, []);

  const moveGraph = useCallback((sourceGraphPath: string, targetGraphPath: string) => {
    void actionRefs.current.handleSidebarMoveGraph(sourceGraphPath, targetGraphPath);
  }, []);

  const deleteNode = useCallback((file: GraphTreeFileData, graphPath: string) => {
    actionRefs.current.handleSidebarDeleteNode(file, graphPath);
  }, []);

  const deleteGraph = useCallback((graphPath: string) => {
    void actionRefs.current.handleSidebarDeleteGraph(graphPath);
  }, []);

  const downloadGraph = useCallback((graphPath: string) => {
    void actionRefs.current.handleSidebarDownloadGraph(graphPath);
  }, []);

  const setGraphColor = useCallback((graphPath: string, color: string | null) => {
    void actionRefs.current.handleSidebarSetGraphColor(graphPath, color);
  }, []);

  const setGraphCanvasDisabled = useCallback((graphPath: string, disabled: boolean) => {
    void actionRefs.current.handleSidebarSetGraphCanvasDisabled(graphPath, disabled);
  }, []);

  const setNodeColor = useCallback((documentId: string, color: string | null) => {
    void actionRefs.current.handleSidebarSetNodeColor(documentId, color);
  }, []);

  const rebuildIndex = useCallback(() => {
    void actionRefs.current.handleSidebarRebuildIndex();
  }, []);

  return useMemo(() => ({
    selectWorkspace,
    selectHome,
    selectInbox,
    selectPinned,
    selectGraph,
    openGraphViolations,
    openDocument,
    createGraph,
    createNode,
    renameGraph,
    renameNode,
    moveNode,
    moveGraph,
    deleteNode,
    deleteGraph,
    downloadGraph,
    setGraphColor,
    setGraphCanvasDisabled,
    setNodeColor,
    rebuildIndex,
  }), [
    createGraph,
    createNode,
    deleteGraph,
    deleteNode,
    moveGraph,
    moveNode,
    openDocument,
    openGraphViolations,
    rebuildIndex,
    renameGraph,
    renameNode,
    selectGraph,
    selectHome,
    selectInbox,
    selectPinned,
    selectWorkspace,
    downloadGraph,
    setGraphColor,
    setGraphCanvasDisabled,
    setNodeColor,
  ]);
}