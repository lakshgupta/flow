import { useCallback, useEffect, useMemo, useState } from "react";
import { Pin, PinOff } from "lucide-react";

import { Button } from "./ui/button";
import { loadPinnedPage, unpinBlock } from "../lib/api";
import type { PinnedBlock } from "../types";

const PAGE_SIZE = 20;

const BLOCK_TYPE_LABELS: Record<string, string> = {
  paragraph: "Text",
  header: "Heading",
  "list-item": "List item",
  quote: "Quote",
  code: "Code",
  table: "Table",
  image: "Image",
  attachment: "Attachment",
  pdf: "PDF",
  mermaid: "Mermaid",
  excalidraw: "Drawing",
  math: "Math",
  command: "Command",
  delimiter: "Divider",
  rawMarkdown: "Markdown",
};

export type PinnedGroup = {
  key: string;
  label: string;
  items: PinnedBlock[];
};

/** Group already-ordered rows by the block's creation day, preserving order. */
export function groupPinnedBlocksByDay(items: PinnedBlock[]): PinnedGroup[] {
  const groups: PinnedGroup[] = [];
  for (const item of items) {
    const key = dayKey(item.blockCreatedAt);
    const existing = groups[groups.length - 1];
    if (existing !== undefined && existing.key === key) {
      existing.items.push(item);
      continue;
    }
    groups.push({ key, label: dayLabel(key), items: [item] });
  }
  return groups;
}

function dayKey(createdAt: string): string {
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

function dayLabel(key: string): string {
  if (key === "") return "Date unknown";
  const parsed = new Date(`${key}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return "Date unknown";
  return parsed.toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function blockTypeLabel(type: string, marker?: string): string {
  if (type === "list-item") {
    if (marker === "check") return "Checklist";
    if (marker === "toggle") return "Toggle list";
    if (marker === "ordered") return "Numbered list";
  }
  return BLOCK_TYPE_LABELS[type] ?? type;
}

function pinKey(item: PinnedBlock): string {
  return `${item.documentId}\u0000${item.blockId}`;
}

type PinnedSurfaceProps = {
  onOpenBlock: (documentId: string, graphPath: string, blockId: string) => void;
};

type PinnedState = {
  items: PinnedBlock[];
  total: number;
  page: number;
  loading: boolean;
  error: string;
};

export function PinnedSurface({ onOpenBlock }: PinnedSurfaceProps) {
  const [state, setState] = useState<PinnedState>({
    items: [],
    total: 0,
    page: 0,
    loading: true,
    error: "",
  });
  const { items, total, page, loading, error } = state;

  const loadPage = useCallback(async (nextPage: number): Promise<void> => {
    setState((current) => ({ ...current, loading: true, error: "" }));
    try {
      const response = await loadPinnedPage(nextPage * PAGE_SIZE, PAGE_SIZE);
      setState({
        items: response.items,
        total: response.total,
        page: nextPage,
        loading: false,
        error: "",
      });
    } catch (loadError) {
      setState((current) => ({
        ...current,
        loading: false,
        error: loadError instanceof Error ? loadError.message : "Could not load pinned blocks.",
      }));
    }
  }, []);

  useEffect(() => {
    void loadPage(0);
  }, [loadPage]);

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const groups = useMemo(() => groupPinnedBlocksByDay(items), [items]);

  const handleUnpin = useCallback(
    async (item: PinnedBlock): Promise<void> => {
      const removedKey = pinKey(item);
      const previous = state;
      setState((current) => ({
        ...current,
        items: current.items.filter((row) => pinKey(row) !== removedKey),
        total: Math.max(0, current.total - 1),
        error: "",
      }));
      try {
        await unpinBlock(item.documentId, item.blockId);
        window.dispatchEvent(new Event("flow:pins-changed"));
        // Removing the last row of a trailing page should land on a page that
        // still has content.
        const remaining = previous.items.length - 1;
        if (remaining === 0 && previous.page > 0) {
          void loadPage(previous.page - 1);
        }
      } catch (unpinError) {
        setState(previous);
        setState((current) => ({
          ...current,
          error: unpinError instanceof Error ? unpinError.message : "Could not unpin this block.",
        }));
      }
    },
    [loadPage, state],
  );

  return (
    <section className="pinned-surface" aria-label="Pinned blocks">
      <header className="pinned-surface-header">
        <h1 className="pinned-surface-title">Pinned blocks</h1>
        <p className="pinned-surface-subtitle">
          {total === 0 ? "No pinned blocks yet." : `${total} pinned block${total === 1 ? "" : "s"}`}
        </p>
      </header>

      {error !== "" ? (
        <p className="pinned-surface-error" role="alert">
          {error}
        </p>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="pinned-surface-loading" aria-label="Loading pinned blocks">
          <div className="skeleton-line skeleton-line-lg" />
          <div className="skeleton-line skeleton-line-md" />
          <div className="skeleton-line skeleton-line-sm" />
        </div>
      ) : items.length === 0 && error === "" ? (
        <div className="pinned-surface-empty">
          <Pin size={20} aria-hidden="true" />
          <p className="pinned-surface-empty-title">Pin a block to find it here later.</p>
          <p className="pinned-surface-empty-hint">
            Open a block&rsquo;s settings menu (<span aria-hidden="true">⋮⋮</span>) and choose
            <strong> Pin block</strong>.
          </p>
        </div>
      ) : (
        <div className="pinned-surface-groups">
          {groups.map((group) => (
            <section className="pinned-group" key={group.key} aria-label={group.label}>
              <h2 className="pinned-group-heading">{group.label}</h2>
              <ul className="pinned-group-list">
                {group.items.map((item) => (
                  <li className="pinned-row" key={pinKey(item)}>
                    <button
                      type="button"
                      className="pinned-row-main"
                      onClick={() => onOpenBlock(item.documentId, item.graph, item.blockId)}
                    >
                      <span className="pinned-row-snippet">{item.snippet}</span>
                      <span className="pinned-row-meta">
                        <span className="pinned-row-type">{blockTypeLabel(item.blockType, item.blockMarker)}</span>
                        <span className="pinned-row-separator" aria-hidden="true">
                          ·
                        </span>
                        <span className="pinned-row-document">{item.documentTitle}</span>
                        {item.graph !== "" ? (
                          <span className="pinned-row-graph">{item.graph}</span>
                        ) : null}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="pinned-row-unpin"
                      aria-label={`Unpin block from ${item.documentTitle}`}
                      title="Unpin block"
                      onClick={() => {
                        void handleUnpin(item);
                      }}
                    >
                      <PinOff size={15} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {pageCount > 1 ? (
        <nav className="pinned-pagination" aria-label="Pinned pages">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page === 0 || loading}
            onClick={() => {
              void loadPage(page - 1);
            }}
          >
            Previous
          </Button>
          <span className="pinned-pagination-status">
            Page {page + 1} of {pageCount}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page + 1 >= pageCount || loading}
            onClick={() => {
              void loadPage(page + 1);
            }}
          >
            Next
          </Button>
        </nav>
      ) : null}
    </section>
  );
}
