import { describe, expect, it } from "vitest";

import {
  CANVAS_CULL_OVERSCAN_PX,
  canvasViewportWorldRect,
  cullGraphCanvasEdgeGeometry,
  cullGraphCanvasNodes,
  quantizedCanvasCullKey,
  rectsIntersect,
} from "./canvasCulling";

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

describe("quantized canvas cull key", () => {
  const size = { width: 1600, height: 900 };

  it("stays stable across small pans and zooms", () => {
    const base = quantizedCanvasCullKey({ x: 0, y: 0, zoom: 1 }, size);

    expect(quantizedCanvasCullKey({ x: 60, y: -80, zoom: 1.004 }, size)).toBe(base);
  });

  it("changes once the viewport leaves the bucket", () => {
    const base = quantizedCanvasCullKey({ x: 0, y: 0, zoom: 1 }, size);

    expect(quantizedCanvasCullKey({ x: 400, y: 0, zoom: 1 }, size)).not.toBe(base);
    expect(quantizedCanvasCullKey({ x: 0, y: 400, zoom: 1 }, size)).not.toBe(base);
    expect(quantizedCanvasCullKey({ x: 0, y: 0, zoom: 1.06 }, size)).not.toBe(base);
  });
});

describe("edge viewport culling", () => {
  const geometry = [
    { id: "near", bounds: { left: 0, top: 0, right: 200, bottom: 200 } },
    { id: "far", bounds: { left: 5000, top: 5000, right: 5200, bottom: 5200 } },
  ];

  it("keeps only edges whose bounds overlap the view", () => {
    const rect = { left: -100, top: -100, right: 500, bottom: 500 };

    expect(cullGraphCanvasEdgeGeometry(geometry, rect).map((item) => item.id)).toEqual(["near"]);
  });

  it("keeps a long edge whose span crosses the view even when both endpoints are outside", () => {
    const spanning = [{ id: "span", bounds: { left: -2000, top: 50, right: 2000, bottom: 50 } }];

    expect(
      cullGraphCanvasEdgeGeometry(spanning, { left: 0, top: 0, right: 100, bottom: 100 }).map((item) => item.id),
    ).toEqual(["span"]);
  });

  it("keeps every edge when the view rectangle is not finite", () => {
    const rect = { left: Number.NaN, top: 0, right: 100, bottom: 100 };

    expect(cullGraphCanvasEdgeGeometry(geometry, rect)).toBe(geometry);
  });

  it("treats touching rectangles as intersecting", () => {
    const rect = { left: 200, top: 0, right: 400, bottom: 400 };

    expect(rectsIntersect({ left: 0, top: 0, right: 200, bottom: 200 }, rect)).toBe(true);
    expect(rectsIntersect({ left: 401, top: 0, right: 600, bottom: 200 }, rect)).toBe(false);
  });
});
