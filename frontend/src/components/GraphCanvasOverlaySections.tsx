import { X } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Node } from "@xyflow/react";

import { buildGraphCanvasSectionBoxes } from "../lib/graphCanvasSections";
import type { GraphCanvasFlowNodeData, GraphCanvasSectionPayload } from "../types";

export type GraphCanvasOverlaySectionsProps = {
  nodes: Node<GraphCanvasFlowNodeData>[];
  sections: GraphCanvasSectionPayload[];
  viewport: { x: number; y: number; zoom: number };
  onRename: (sectionId: string, title: string) => void;
  onDelete: (sectionId: string) => void;
};

/**
 * GraphCanvasOverlaySections draws each manual section as one container behind
 * the nodes it groups. The title is editable in place; membership is persisted
 * by the host app, so only the title is a local draft here.
 */
export function GraphCanvasOverlaySections({
  nodes,
  sections,
  viewport,
  onRename,
  onDelete,
}: GraphCanvasOverlaySectionsProps) {
  const boxes = useMemo(() => buildGraphCanvasSectionBoxes(nodes, sections), [nodes, sections]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  if (boxes.length === 0) {
    return null;
  }

  const commitTitle = (sectionId: string, fallbackTitle: string): void => {
    const draft = draftsRef.current[sectionId];
    if (draft === undefined) {
      return;
    }

    setDrafts((current) => {
      const next = { ...current };
      delete next[sectionId];
      return next;
    });

    const nextTitle = draft.trim();
    if (nextTitle === "" || nextTitle === fallbackTitle.trim()) {
      return;
    }
    onRename(sectionId, nextTitle);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>, sectionId: string, fallbackTitle: string): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDrafts((current) => {
        const next = { ...current };
        delete next[sectionId];
        return next;
      });
      event.currentTarget.blur();
    }
  };

  return (
    <div
      className="graph-canvas-section-layer"
      style={{
        transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
        transformOrigin: "top left",
      }}
    >
      {boxes.map((box) => (
        <section
          key={box.id}
          className="graph-canvas-section"
          data-section-id={box.id}
          aria-label={`Canvas section ${box.title}`}
          style={{
            left: `${box.x}px`,
            top: `${box.y}px`,
            width: `${box.width}px`,
            height: `${box.height}px`,
          }}
        >
          <header className="graph-canvas-section-header">
            <input
              className="graph-canvas-section-title"
              value={drafts[box.id] ?? box.title}
              aria-label={`Rename section ${box.title}`}
              onChange={(event) => {
                const value = event.target.value;
                setDrafts((current) => ({ ...current, [box.id]: value }));
              }}
              onBlur={() => commitTitle(box.id, box.title)}
              onKeyDown={(event) => handleKeyDown(event, box.id, box.title)}
              onPointerDown={(event) => event.stopPropagation()}
            />
            <span className="graph-canvas-section-count">{box.count}</span>
            <button
              type="button"
              className="graph-canvas-section-remove"
              aria-label={`Delete section ${box.title}`}
              title="Delete section"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onDelete(box.id);
              }}
            >
              <X size={12} />
            </button>
          </header>
        </section>
      ))}
    </div>
  );
}
