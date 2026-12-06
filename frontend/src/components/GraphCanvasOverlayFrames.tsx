import { Boxes } from "lucide-react";
import { useMemo, type CSSProperties } from "react";

import { buildGraphCanvasFrames } from "../lib/graphCanvasFrames";
import type { GraphCanvasFlowNodeData } from "../types";
import type { Node } from "@xyflow/react";

export interface GraphCanvasOverlayFramesProps {
  nodes: Node<GraphCanvasFlowNodeData>[];
  selectedGraphPath: string;
  viewport: { x: number; y: number; zoom: number };
}

/**
 * GraphCanvasOverlayFrames draws one container per subgraph of the selected
 * graph, nested by path depth. The layer shares the canvas viewport transform
 * but stays non-interactive so nodes, edges, and the pane keep their hit areas.
 */
export function GraphCanvasOverlayFrames({
  nodes,
  selectedGraphPath,
  viewport,
}: GraphCanvasOverlayFramesProps) {
  const frames = useMemo(
    () => buildGraphCanvasFrames(nodes, selectedGraphPath),
    [nodes, selectedGraphPath],
  );

  if (frames.length === 0) {
    return null;
  }

  return (
    <div
      className="graph-canvas-frame-layer"
      style={{
        transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
        transformOrigin: "top left",
      }}
      aria-hidden="true"
    >
      {frames.map((frame) => (
        <div
          key={frame.id}
          className="graph-canvas-frame"
          data-frame-path={frame.id}
          style={{
            left: `${frame.x}px`,
            top: `${frame.y}px`,
            width: `${frame.width}px`,
            height: `${frame.height}px`,
            zIndex: frame.depth,
            ...(frame.color !== undefined ? { "--graph-frame-color": frame.color } as CSSProperties : {}),
          }}
          title={frame.id}
        >
          <span className="graph-canvas-frame-label">
            <Boxes size={12} />
            <span>{frame.label}</span>
            <span className="graph-canvas-frame-count">{frame.count}</span>
          </span>
        </div>
      ))}
    </div>
  );
}
