import { useMemo } from "react";

import type { CommandPaletteAction, CommandPaletteMode } from "../components/CommandPalette";
import { useLatestRef } from "./useLatestRef";

/** Fresh callbacks each render; the hook keeps the returned actions stable. */
export type CommandPaletteActionHandlers = {
  openQuickCapture: () => void;
  selectHome: () => void;
  selectInbox: () => void;
  selectPinned: () => void;
  setPaletteMode: (mode: CommandPaletteMode) => void;
  openSearchPanel: () => void;
  openInfoPanel: () => void;
  openCalendar: () => void;
  createDocument: (type: "note" | "task") => void;
  openSettings: () => void;
  openHelp: () => void;
};

export type CommandPaletteActionContext = {
  selectedGraphPath: string;
  hasSelectedDocument: boolean;
  selectedDocumentTitle: string;
};

/**
 * Builds the command palette action list for the current surface.
 *
 * The handlers arrive fresh on every App render, so they go through a ref and
 * each `run` reads the newest one. The list identity only changes when the
 * selected graph or document title changes (the only data the labels use),
 * which keeps the memoized CommandPalette from re-rendering on other state
 * changes.
 */
export function useCommandPaletteActions(
  context: CommandPaletteActionContext,
  handlers: CommandPaletteActionHandlers,
): CommandPaletteAction[] {
  const handlersRef = useLatestRef(handlers);
  const { selectedGraphPath, hasSelectedDocument, selectedDocumentTitle } = context;

  return useMemo<CommandPaletteAction[]>(
    () => [
      {
        id: "quick-capture",
        label: "Quick capture",
        description: "Send a note to the Inbox without leaving this view",
        keywords: ["inbox", "new", "note", "capture"],
        shortcut: "Ctrl/Cmd Shift N",
        kind: "capture",
        run: () => handlersRef.current.openQuickCapture(),
      },
      {
        id: "go-home",
        label: "Go to Home",
        description: "Open the workspace home document",
        keywords: ["start", "dashboard"],
        kind: "navigation",
        run: () => handlersRef.current.selectHome(),
      },
      {
        id: "go-inbox",
        label: "Go to Inbox",
        description: "Review quick captures and unfiled notes",
        keywords: ["capture", "notes", "triage"],
        kind: "navigation",
        run: () => handlersRef.current.selectInbox(),
      },
      {
        id: "go-pinned",
        label: "Go to Pinned blocks",
        description: "Open your pinned blocks",
        keywords: ["bookmarks", "pins", "pinned"],
        kind: "navigation",
        run: () => handlersRef.current.selectPinned(),
      },
      {
        id: "quick-switcher",
        label: "Quick switcher",
        description: "Jump to a document or graph",
        keywords: ["open", "search", "find", "navigate"],
        shortcut: "Ctrl/Cmd O",
        kind: "search",
        run: () => handlersRef.current.setPaletteMode("search"),
      },
      {
        id: "workspace-search",
        label: "Search workspace",
        description: "Search titles, descriptions, and bodies in the right rail",
        keywords: ["find", "full text"],
        shortcut: "Ctrl/Cmd Shift F",
        kind: "search",
        run: () => handlersRef.current.openSearchPanel(),
      },
      {
        id: "open-calendar",
        label: "Open calendar",
        description: "Browse documents by date",
        keywords: ["dates", "daily"],
        kind: "navigation",
        run: () => handlersRef.current.openCalendar(),
      },
      ...(selectedGraphPath !== ""
        ? [
            {
              id: "new-note",
              label: "New note in this graph",
              description: `Create a note in ${selectedGraphPath}`,
              keywords: ["create", "document"],
              kind: "create" as const,
              run: () => handlersRef.current.createDocument("note"),
            },
            {
              id: "new-task",
              label: "New task in this graph",
              description: `Create a task in ${selectedGraphPath}`,
              keywords: ["create", "todo"],
              kind: "create" as const,
              run: () => handlersRef.current.createDocument("task"),
            },
          ]
        : []),
      ...(hasSelectedDocument
        ? [
            {
              id: "open-info",
              label: "Open Info and backlinks",
              description: `Context for ${selectedDocumentTitle}`,
              keywords: ["details", "links", "references"],
              kind: "info" as const,
              run: () => handlersRef.current.openInfoPanel(),
            },
          ]
        : []),
      {
        id: "open-settings",
        label: "Open settings",
        description: "Workspace, appearance, and keyboard settings",
        keywords: ["preferences", "config"],
        kind: "settings",
        run: () => handlersRef.current.openSettings(),
      },
      {
        id: "open-help",
        label: "Open help",
        description: "Feature guide with diagrams and a topic index",
        keywords: ["docs", "guide", "manual", "how to"],
        kind: "settings",
        run: () => handlersRef.current.openHelp(),
      },
    ],
    [handlersRef, hasSelectedDocument, selectedDocumentTitle, selectedGraphPath],
  );
}
