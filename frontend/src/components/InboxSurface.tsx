import { CheckSquare, FileText, Inbox, Plus, Terminal } from "lucide-react";

import { formatDocumentType } from "../lib/docUtils";
import type { InboxItem } from "../lib/inbox";
import type { GraphTreeNodeData } from "../types";
import { Button } from "./ui/button";

type InboxSurfaceProps = {
  items: InboxItem[];
  destinations: GraphTreeNodeData[];
  onOpenItem: (item: InboxItem) => void;
  onFileItem: (item: InboxItem, targetGraph: string) => void;
  onCapture: () => void;
};

function typeIcon(type: string) {
  if (type === "task") return <CheckSquare size={15} aria-hidden="true" />;
  if (type === "command") return <Terminal size={15} aria-hidden="true" />;
  return <FileText size={15} aria-hidden="true" />;
}

export function InboxSurface({ items, destinations, onOpenItem, onFileItem, onCapture }: InboxSurfaceProps) {
  return (
    <section className="inbox-surface" aria-label="Inbox">
      <header className="inbox-surface-header">
        <div className="inbox-surface-heading">
          <h1 className="inbox-surface-title">Inbox</h1>
          <p className="inbox-surface-subtitle">
            {items.length === 0
              ? "Nothing waiting to be filed."
              : `${items.length} unfiled ${items.length === 1 ? "note" : "notes"}.`}
          </p>
        </div>
        <Button type="button" onClick={onCapture} className="inbox-capture-button">
          <Plus size={15} aria-hidden="true" />
          Capture
        </Button>
      </header>

      {items.length === 0 ? (
        <div className="inbox-surface-empty">
          <Inbox size={22} aria-hidden="true" />
          <p className="inbox-surface-empty-title">Capture first, organize later.</p>
          <p className="inbox-surface-empty-hint">
            Press <kbd>Ctrl/Cmd + Shift + N</kbd> anywhere, or use the button above.
            Captures land here until you file them into a graph.
          </p>
        </div>
      ) : (
        <ul className="inbox-list">
          {items.map((item) => (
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
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
