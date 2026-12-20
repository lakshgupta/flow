import { useMemo } from "react";
import type { Node } from "@xyflow/react";

import {
  buildGraphCanvasDateColumnBoxes,
  type GraphCanvasDateLayoutMode,
} from "../lib/graphCanvasDateLayout";
import type { GraphCanvasFlowNodeData } from "../types";

export type GraphCanvasOverlayDateColumnsProps = {
  nodes: Node<GraphCanvasFlowNodeData>[];
  mode: GraphCanvasDateLayoutMode;
  viewport: { x: number; y: number; zoom: number };
};

/** Draws column groups for the timeline and calendar canvas layouts. */
export function GraphCanvasOverlayDateColumns({
  nodes,
  mode,
  viewport,
}: GraphCanvasOverlayDateColumnsProps) {
  const columns = useMemo(() => buildGraphCanvasDateColumnBoxes(nodes, mode), [nodes, mode]);

  if (columns.length === 0) {
    return null;
  }

  return (
    <div
      className="graph-canvas-date-layer"
      style={{
        transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
        transformOrigin: "top left",
      }}
    >
      {columns.map((column) => (
        <section
          key={column.key}
          className={`graph-canvas-date-column${column.unscheduled ? " graph-canvas-date-column-unscheduled" : ""}`}
          aria-label={`${column.label} column`}
          style={{
            left: `${column.x}px`,
            top: `${column.y}px`,
            width: `${column.width}px`,
            height: `${column.height}px`,
          }}
        >
          <header className="graph-canvas-date-column-header">
            <span className="graph-canvas-date-column-title">{column.label}</span>
            <span className="graph-canvas-date-column-count">{column.count}</span>
          </header>
        </section>
      ))}
    </div>
  );
}
