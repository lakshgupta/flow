import { useCallback, useMemo } from "react";

import { useLatestRef } from "./useLatestRef";

export type RightRailControlsActions = {
  openSettings: () => void;
  openHelp: () => void;
  toggleSearch: () => void;
  toggleCalendar: () => void;
  toggleInfo: () => void;
  toggleViolations: () => void;
  openDocument: () => void;
  navigateHome: () => void;
};

type UseRightRailControlsActionsArgs = {
  setSettingsDialogOpen: (open: boolean) => void;
  setSettingsTab: (tab: "general" | "workspaces" | "about" | "theme" | "keyboard" | "help" | "stop") => void;
  toggleRightPanel: (tab: "calendar" | "info" | "search" | "document" | "violations") => void;
  handleSelectedNodeDocumentButtonClick: () => void;
  handleNavigateHome: () => void;
};

export function useRightRailControlsActions({
  setSettingsDialogOpen,
  setSettingsTab,
  toggleRightPanel,
  handleSelectedNodeDocumentButtonClick,
  handleNavigateHome,
}: UseRightRailControlsActionsArgs): RightRailControlsActions {
  const actionRefs = useLatestRef({
    setSettingsDialogOpen,
    setSettingsTab,
    toggleRightPanel,
    handleSelectedNodeDocumentButtonClick,
    handleNavigateHome,
  });

  const openSettings = useCallback(() => {
    actionRefs.current.setSettingsDialogOpen(true);
  }, []);

  const openHelp = useCallback(() => {
    actionRefs.current.setSettingsTab("help");
    actionRefs.current.setSettingsDialogOpen(true);
  }, []);

  const toggleSearch = useCallback(() => {
    actionRefs.current.toggleRightPanel("search");
  }, []);

  const toggleCalendar = useCallback(() => {
    actionRefs.current.toggleRightPanel("calendar");
  }, []);

  const toggleInfo = useCallback(() => {
    actionRefs.current.toggleRightPanel("info");
  }, []);

  const toggleViolations = useCallback(() => {
    actionRefs.current.toggleRightPanel("violations");
  }, []);

  const openDocument = useCallback(() => {
    actionRefs.current.handleSelectedNodeDocumentButtonClick();
  }, []);

  const navigateHome = useCallback(() => {
    actionRefs.current.handleNavigateHome();
  }, []);

  return useMemo(() => ({
    openSettings,
    openHelp,
    toggleSearch,
    toggleCalendar,
    toggleInfo,
    toggleViolations,
    openDocument,
    navigateHome,
  }), [navigateHome, openDocument, openHelp, openSettings, toggleCalendar, toggleInfo, toggleSearch, toggleViolations]);
}