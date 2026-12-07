import { Check, CheckSquare, FileText, Inbox, ListFilter, Plus, Terminal } from "lucide-react";

import { formatDocumentType } from "../lib/docUtils";
import { isInboxTaskOpen, type InboxItem } from "../lib/inbox";
import type { GraphTreeNodeData } from "../types";
import { Button } from "./ui/button";

type InboxSurfaceProps = {
  items: InboxItem[];
  destinations: GraphTreeNodeData[];
  /** Total captured tasks, including ones the open-task filter hides. */
  taskCount: number;
  showOpenTasksOnly: boolean;
  onToggleOpenTasks: () => void;
  onCompleteItem: (item: InboxItem) => void;
  onOpenItem: (item: InboxItem) => void;
  onFileItem: (item: InboxItem, targetGraph: string) => void;
  onCapture: () => void;
};

function typeIcon(type: string) {
  if (type === "task") return <CheckSquare size={15} aria-hidden="true" />;
  if (type === "command") return <Terminal size={15} aria-hidden="true" />;
  return <FileText size={15} aria-hidden="true" />;
}

function taskStatusLabel(item: InboxItem): string {
  const status = (item.status ?? "").trim();
  if (status !== "") {
    return status;
  }
  return isInboxTaskOpen(item) ? "Open" : "Done";
}

export function InboxSurface({
  items,
  destinations,
  taskCount,
  showOpenTasksOnly,
  onToggleOpenTasks,
  onCompleteItem,
  onOpenItem,
  onFileItem,
  onCapture,
}: InboxSurfaceProps) {
  const filterHidesEverything = showOpenTasksOnly && taskCount > 0 && items.length === 0;

  return (
    <section className="inbox-surface" aria-label="Inbox">
      <header className="inbox-surface-header">
        <div className="inbox-surface-heading">
          <h1 className="inbox-surface-title">Inbox</h1>
          <p className="inbox-surface-subtitle">
            {items.length === 0
              ? filterHidesEverything
                ? "No open tasks left."
                : "Nothing waiting to be filed."
              : `${items.length} unfiled ${items.length === 1 ? "item" : "items"}.`}
          </p>
        </div>
        <div className="inbox-surface-actions">
          {taskCount > 0 ? (
            <button
              type="button"
              className="inbox-filter-toggle"
              aria-pressed={showOpenTasksOnly}
              onClick={onToggleOpenTasks}
            >
              <ListFilter size={14} aria-hidden="true" />
              Open tasks only
            </button>
          ) : null}
          <Button type="button" onClick={onCapture} className="inbox-capture-button">
            <Plus size={15} aria-hidden="true" />
            Capture
          </Button>
        </div>
      </header>

      {items.length === 0 ? (
        <div className="inbox-surface-empty">
          <Inbox size={22} aria-hidden="true" />
          {filterHidesEverything ? (
            <>
              <p className="inbox-surface-empty-title">All captured tasks are done.</p>
              <p className="inbox-surface-empty-hint">
                Turn off the open-task filter to see completed captures.
              </p>
            </>
          ) : (
            <>
              <p className="inbox-surface-empty-title">Capture first, organize later.</p>
              <p className="inbox-surface-empty-hint">
                Press <kbd>Ctrl/Cmd + Shift + N</kbd> anywhere, or use the button above.
                Captures land here until you file them into a graph.
              </p>
            </>
          )}
        </div>
      ) : (
        <ul className="inbox-list">
          {items.map((item) => {
            const itemIsOpenTask = item.type === "task" && isInboxTaskOpen(item);

            return (
              <li className="inbox-row" key={item.id}>
                <button
                  type="button"
                  className="inbox-row-main"
                  onClick={() => onOpenItem(item)}
                >
                  <span className="inbox-row-title">{item.title}</span>
                  <span className="inbox-row-meta">
                    <span className="inbox-row-type">
                      {typeIcon(item.type)}
                      {formatDocumentType(item.type)}
                    </span>
                    <span className="inbox-row-file">{item.fileName}</span>
                  </span>
                </button>
                <div className="inbox-row-actions">
                  {item.type === "task" ? (
                    <>
                      <span className={`inbox-row-status${itemIsOpenTask ? "" : " inbox-row-status-done"}`}>
                        {taskStatusLabel(item)}
                      </span>
                      {itemIsOpenTask ? (
                        <button
                          type="button"
                          className="inbox-row-done"
                          aria-label={`Mark ${item.title} done`}
                          title="Mark done"
                          onClick={() => onCompleteItem(item)}
                        >
                          <Check size={13} aria-hidden="true" />
                        </button>
                      ) : null}
                    </>
                  ) : null}
                  {destinations.length > 0 ? (
                    <label className="inbox-row-file-into">
                      <span className="inbox-row-file-into-label">File into</span>
                      <select
                        className="inbox-row-file-select"
                        value=""
                        aria-label={`File ${item.title} into a graph`}
                        onChange={(event) => {
                          const target = event.target.value;
                          if (target !== "") onFileItem(item, target);
                        }}
                      >
                        <option value="">Choose a graph…</option>
                        {destinations.map((graph) => (
                          <option key={graph.graphPath} value={graph.graphPath}>
                            {graph.displayName}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
