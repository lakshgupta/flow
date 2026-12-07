import { describe, expect, it } from "vitest";

import { CANVAS_CULL_OVERSCAN_PX, canvasViewportWorldRect, cullGraphCanvasNodes } from "./canvasCulling";

function makeNode(id: string, x: number, y: number, width = 288, height = 130) {
  return { id, position: { x, y }, width, height };
}

describe("canvas viewport culling", () => {
  it("converts the viewport into a world rectangle with an overscan margin", () => {
    const rect = canvasViewportWorldRect({ x: -200, y: -100, zoom: 2 }, 1000, 600, 400);

    expect(rect).toEqual({ left: -100, top: -150, right: 800, bottom: 550 });
  });

  it("falls back to zoom 1 for a zero zoom so math stays finite", () => {
    const rect = canvasViewportWorldRect({ x: 0, y: 0, zoom: 0 }, 500, 500, 0);

    expect(rect).toEqual({ left: 0, top: 0, right: 500, bottom: 500 });
  });

  it("keeps nodes that intersect the view and drops the rest", () => {
    const nodes = [
      makeNode("visible", 100, 100),
      makeNode("straddling", -200, 200),
      makeNode("far-right", 5000, 0),
      makeNode("far-below", 0, 5000),
    ];
    const rect = canvasViewportWorldRect({ x: 0, y: 0, zoom: 1 }, 800, 600, 0);

    expect(cullGraphCanvasNodes(nodes, rect).map((node) => node.id)).toEqual(["visible", "straddling"]);
  });

  it("treats an oversized rectangle as fully visible without overscan", () => {
    const rect = canvasViewportWorldRect({ x: 0, y: 0, zoom: 1 }, 10_000, 10_000, 0);
    const nodes = [makeNode("a", 0, 0), makeNode("b", 9000, 9000)];

    expect(cullGraphCanvasNodes(nodes, rect)).toHaveLength(2);
    expect(CANVAS_CULL_OVERSCAN_PX).toBe(400);
  });

  it("mounts a small slice of a large spread-out graph", () => {
    const nodes = Array.from({ length: 400 }, (_, index) =>
      makeNode(`node-${index}`, (index % 20) * 1000, Math.floor(index / 20) * 1000),
    );
    const rect = canvasViewportWorldRect({ x: 0, y: 0, zoom: 1 }, 1600, 900);
    const visible = cullGraphCanvasNodes(nodes, rect);

    expect(visible.length).toBeLessThanOrEqual(6);
    expect(visible.map((node) => node.id)).toContain("node-0");
  });

  it("keeps every node when the view rectangle is not finite", () => {
    const nodes = [makeNode("a", 0, 0)];
    const rect = canvasViewportWorldRect({ x: Number.NaN, y: 0, zoom: 1 }, 800, 600, 0);

    expect(cullGraphCanvasNodes(nodes, rect)).toBe(nodes);
  });
});
