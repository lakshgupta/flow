import { useEffect } from "react";

import { isLinuxWailsDesktop, wailsCurrentWindow } from "../lib/wailsBindings";

const INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [role="link"], [contenteditable="true"]';

/**
 * Linux desktop uses a frameless Wails window so Flow draws the title bar
 * itself. This adds the drag-region marker class and a double-click handler on
 * the header area that toggles maximise through Wails instead of GTK.
 */
export function useLinuxDesktopWindowChrome(): void {
  const linuxDesktop = isLinuxWailsDesktop();

  useEffect(() => {
    if (!linuxDesktop) return;

    document.body.classList.add("linux-desktop-frame");

    const handleDoubleClick = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest(INTERACTIVE_SELECTOR) !== null) return;
      if (target.closest(".workspace-shell-header, .shell-sidebar-header") === null) return;
      event.preventDefault();
      void wailsCurrentWindow()
        .then((win) => win?.ToggleMaximise())
        .catch(() => {});
    };

    window.addEventListener("dblclick", handleDoubleClick, true);
    return () => {
      document.body.classList.remove("linux-desktop-frame");
      window.removeEventListener("dblclick", handleDoubleClick, true);
    };
  }, [linuxDesktop]);
}
