import {
  CalendarDays,
  CheckSquare,
  ChevronRight,
  Command,
  FileText,
  Home,
  Inbox,
  Info,
  Pin,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { formatDocumentType } from "../lib/docUtils";
import { isInboxGraphPath } from "../lib/inbox";
import type { GraphTreeResponse, SearchResult } from "../types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";

export type CommandPaletteMode = "commands" | "search";

export type CommandPaletteActionKind =
  | "capture"
  | "navigation"
  | "create"
  | "search"
  | "settings"
  | "info";

export type CommandPaletteAction = {
  id: string;
  label: string;
  description?: string;
  keywords?: string[];
  shortcut?: string;
  kind?: CommandPaletteActionKind;
  run: () => void;
};

type PaletteItem =
  | { id: string; kind: "command"; action: CommandPaletteAction }
  | { id: string; kind: "graph"; graphPath: string; displayName: string; countLabel: string }
  | { id: string; kind: "document"; result: SearchResult };

type PaletteSection = {
  title: string;
  items: Array<PaletteItem & { index: number }>;
};

type CommandPaletteProps = {
  open: boolean;
  mode: CommandPaletteMode;
  commands: CommandPaletteAction[];
  graphTree: GraphTreeResponse | null;
  onOpenChange: (open: boolean) => void;
  onOpenDocument: (result: SearchResult) => void;
  onOpenGraph: (graphPath: string) => void;
  searchDocuments: (query: string) => Promise<SearchResult[]>;
};

function actionIcon(kind: CommandPaletteActionKind | undefined) {
  switch (kind) {
    case "capture":
      return <Sparkles size={16} aria-hidden="true" />;
    case "navigation":
      return <Home size={16} aria-hidden="true" />;
    case "create":
      return <FileText size={16} aria-hidden="true" />;
    case "search":
      return <Search size={16} aria-hidden="true" />;
    case "settings":
      return <Settings size={16} aria-hidden="true" />;
    case "info":
      return <Info size={16} aria-hidden="true" />;
    default:
      return <Command size={16} aria-hidden="true" />;
  }
}

function itemIcon(item: PaletteItem) {
  if (item.kind === "command") return actionIcon(item.action.kind);
  if (item.kind === "graph") return <Pin size={16} aria-hidden="true" />;
  if (item.result.type === "task") return <CheckSquare size={16} aria-hidden="true" />;
  return <FileText size={16} aria-hidden="true" />;
}

function itemTitle(item: PaletteItem): string {
  if (item.kind === "command") return item.action.label;
  if (item.kind === "graph") return item.displayName;
  return item.result.title;
}

function itemSubtitle(item: PaletteItem): string {
  if (item.kind === "command") return item.action.description ?? "";
  if (item.kind === "graph") return `${item.graphPath} · ${item.countLabel}`;
  return `${formatDocumentType(item.result.type)} · ${item.result.graph}`;
}

function matchesQuery(value: string, query: string): boolean {
  return value.toLowerCase().includes(query.toLowerCase());
}

function CommandPaletteComponent({
  open,
  mode,
  commands,
  graphTree,
  onOpenChange,
  onOpenDocument,
  onOpenGraph,
  searchDocuments,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    setSearchResults([]);
    setSearchError("");
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== "search") {
      setSearchLoading(false);
      return;
    }

    const trimmed = query.trim();
    if (trimmed === "") {
      setSearchResults([]);
      setSearchLoading(false);
      setSearchError("");
      return;
    }

    let cancelled = false;
    setSearchLoading(true);
    setSearchError("");
    const timer = window.setTimeout(() => {
      void searchDocuments(trimmed)
        .then((results) => {
          if (cancelled) return;
          setSearchResults(results);
          setSearchLoading(false);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setSearchResults([]);
          setSearchError(error instanceof Error ? error.message : "Search failed.");
          setSearchLoading(false);
        });
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, open, query, searchDocuments]);

  const graphItems = useMemo(() => {
    const trimmed = query.trim();
    return (graphTree?.graphs ?? [])
      .filter((graph) => !isInboxGraphPath(graph.graphPath))
      .filter((graph) => trimmed === "" || matchesQuery(graph.displayName, trimmed) || matchesQuery(graph.graphPath, trimmed));
  }, [graphTree, query]);

  const commandItems = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed === "") return commands;
    return commands.filter((command) =>
      matchesQuery(command.label, trimmed)
      || matchesQuery(command.description ?? "", trimmed)
      || (command.keywords ?? []).some((keyword) => matchesQuery(keyword, trimmed)),
    );
  }, [commands, query]);

  const sections = useMemo((): PaletteSection[] => {
    let index = 0;
    if (mode === "commands") {
      return [{
        title: "Actions",
        items: commandItems.map((action) => ({
          id: `command:${action.id}`,
          kind: "command" as const,
          action,
          index: index++,
        })),
      }];
    }

    const next: PaletteSection[] = [];
    if (graphItems.length > 0) {
      next.push({
        title: "Graphs",
        items: graphItems.map((graph) => ({
          id: `graph:${graph.graphPath}`,
          kind: "graph" as const,
          graphPath: graph.graphPath,
          displayName: graph.displayName,
          countLabel: graph.countLabel,
          index: index++,
        })),
      });
    }
    if (searchResults.length > 0) {
      next.push({
        title: "Documents",
        items: searchResults.map((result) => ({
          id: `document:${result.id}`,
          kind: "document" as const,
          result,
          index: index++,
        })),
      });
    }
    return next;
  }, [commandItems, graphItems, mode, searchResults]);

  const flatItems = useMemo(() => sections.flatMap((section) => section.items), [sections]);
  const itemIds = flatItems.map((item) => item.id).join("|");

  useEffect(() => {
    setActiveIndex((current) => {
      if (flatItems.length === 0) return 0;
      return Math.min(current, flatItems.length - 1);
    });
  }, [flatItems.length, itemIds]);

  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, itemIds]);

  function selectItem(item: PaletteItem | undefined) {
    if (item === undefined) return;
    if (item.kind === "command") {
      onOpenChange(false);
      item.action.run();
      return;
    }
    if (item.kind === "graph") {
      onOpenChange(false);
      onOpenGraph(item.graphPath);
      return;
    }
    onOpenChange(false);
    onOpenDocument(item.result);
  }

  function handleInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatItems.length === 0) return;
      setActiveIndex((current) => (current + 1) % flatItems.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatItems.length === 0) return;
      setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      selectItem(flatItems[activeIndex]);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onOpenChange(false);
    }
  }

  const searchHint = mode === "commands"
    ? "Search actions…"
    : "Search documents and graphs…";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="command-palette-dialog"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">
          {mode === "commands" ? "Command palette" : "Quick switcher"}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {mode === "commands"
            ? "Search and run workspace actions."
            : "Search documents and graphs, then press Enter to open."}
        </DialogDescription>

        <div className="command-palette-input-row">
          {mode === "commands" ? <Command size={18} aria-hidden="true" /> : <Search size={18} aria-hidden="true" />}
          <input
            ref={inputRef}
            type="text"
            className="command-palette-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder={searchHint}
            aria-label={searchHint}
            role="combobox"
            aria-expanded={open}
            aria-controls="command-palette-list"
            aria-activedescendant={flatItems[activeIndex] ? `command-palette-item-${flatItems[activeIndex].index}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="command-palette-mode-key">{mode === "commands" ? "⌘K" : "⌘O"}</kbd>
        </div>

        <div ref={listRef} className="command-palette-list" id="command-palette-list" role="listbox">
          {sections.map((section) => (
            <section className="command-palette-section" key={section.title} aria-label={section.title}>
              <h4 className="command-palette-section-title">{section.title}</h4>
              {section.items.map((item) => (
                <button
                  key={item.id}
                  id={`command-palette-item-${item.index}`}
                  data-palette-index={item.index}
                  type="button"
                  role="option"
                  aria-selected={activeIndex === item.index}
                  className={`command-palette-item${activeIndex === item.index ? " command-palette-item-active" : ""}`}
                  onMouseEnter={() => setActiveIndex(item.index)}
                  onClick={() => selectItem(item)}
                >
                  <span className="command-palette-item-icon">{itemIcon(item)}</span>
                  <span className="command-palette-item-text">
                    <strong>{itemTitle(item)}</strong>
                    {itemSubtitle(item) !== "" ? <span>{itemSubtitle(item)}</span> : null}
                  </span>
                  {item.kind === "command" && item.action.shortcut ? (
                    <kbd className="command-palette-item-shortcut">{item.action.shortcut}</kbd>
                  ) : null}
                  <ChevronRight size={14} className="command-palette-item-chevron" aria-hidden="true" />
                </button>
              ))}
            </section>
          ))}

          {mode === "search" && query.trim() === "" ? (
            <p className="command-palette-empty">Type to search documents, or pick a graph above.</p>
          ) : null}
          {mode === "search" && query.trim() !== "" && searchLoading ? (
            <p className="command-palette-empty">Searching…</p>
          ) : null}
          {mode === "search" && query.trim() !== "" && !searchLoading && searchError !== "" ? (
            <p className="command-palette-empty status-line status-line-error" role="alert">{searchError}</p>
          ) : null}
          {mode === "search" && query.trim() !== "" && !searchLoading && searchError === "" && searchResults.length === 0 ? (
            <p className="command-palette-empty">No matching documents.</p>
          ) : null}
          {mode === "commands" && commandItems.length === 0 ? (
            <p className="command-palette-empty">No matching actions.</p>
          ) : null}
        </div>

        <footer className="command-palette-footer">
          <span><kbd>↑↓</kbd> navigate</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

export const CommandPalette = memo(CommandPaletteComponent);
