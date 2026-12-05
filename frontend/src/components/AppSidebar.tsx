import type { ReactNode } from "react";

import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarHeader, useSidebar } from "./ui/sidebar";

type AppSidebarProps = {
  topContent?: ReactNode;
  navigationContent: ReactNode;
  footerContent?: ReactNode;
  /** App version shown beside the Flow wordmark, e.g. "0.12.1". */
  version?: string;
  onResizeMouseDown?: (e: React.MouseEvent<HTMLDivElement>) => void;
};

export function AppSidebar({
  topContent,
  navigationContent,
  footerContent,
  version,
  onResizeMouseDown,
}: AppSidebarProps) {
  const { open } = useSidebar();

  return (
    <Sidebar className="app-left-sidebar">
      <SidebarHeader className="sidebar-header shell-card-header-tight shell-sidebar-header">
        <div className="shell-sidebar-brand-hero" data-collapsed={!open}>
          {open ? (
            <div className="shell-sidebar-brand-lockup">
              <h2 className="shell-sidebar-brand">Flow</h2>
              {version ? (
                <span className="shell-sidebar-brand-version" aria-label={`Flow version ${version}`}>
                  v{version}
                </span>
              ) : null}
            </div>
          ) : (
            <h2 className="shell-sidebar-brand shell-sidebar-brand-collapsed" title="Flow">F</h2>
          )}
        </div>
      </SidebarHeader>
      <SidebarContent className="shell-rail-tabs-content">
        {topContent ? (
          <SidebarGroup>
            <SidebarGroupContent>{topContent}</SidebarGroupContent>
          </SidebarGroup>
        ) : null}
        <SidebarGroup>
          {navigationContent}
        </SidebarGroup>
      </SidebarContent>
      {footerContent ? (
        <SidebarFooter className="shell-sidebar-footer">{footerContent}</SidebarFooter>
      ) : null}
      <div
        className="sidebar-resize-handle"
        onMouseDown={onResizeMouseDown}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
      />
    </Sidebar>
  );
}