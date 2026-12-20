import { describe, expect, it } from "vitest";

import { buildGraphCanvasFrames, type GraphCanvasFrameNode } from "./graphCanvasFrames";

function makeNode(
  id: string,
  graph: string,
  x: number,
  y: number,
  overrides?: Partial<GraphCanvasFrameNode>,
): GraphCanvasFrameNode {
  return {
    id,
    position: { x, y },
    width: 288,
    height: 130,
    data: { graph },
    ...overrides,
  };
}

describe("buildGraphCanvasFrames", () => {
  it("builds one frame per subgraph below the selected graph", () => {
    const frames = buildGraphCanvasFrames([
      makeNode("root-a", "architecture", 0, 0),
      makeNode("api-a", "architecture/api", 320, 80, { data: { graph: "architecture/api", graphColor: "#7baed1" } }),
      makeNode("api-b", "architecture/api", 320, 260),
    ], "architecture");

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      id: "architecture/api",
      label: "Api",
      depth: 1,
      count: 2,
      color: "#7baed1",
    });
    expect(frames[0].x).toBeLessThan(320);
    expect(frames[0].y).toBeLessThan(80);
    expect(frames[0].width).toBeGreaterThan(288);
    expect(frames[0].height).toBeGreaterThan(310);
  });

  it("nests a parent frame around its child frame", () => {
    const frames = buildGraphCanvasFrames([
      makeNode("api-a", "architecture/api", 320, 80),
      makeNode("handler-a", "architecture/api/handlers", 640, 160),
    ], "architecture");

    const api = frames.find((frame) => frame.id === "architecture/api");
    const handlers = frames.find((frame) => frame.id === "architecture/api/handlers");
    expect(api).toBeDefined();
    expect(handlers).toBeDefined();
    expect(api!.depth).toBe(1);
    expect(handlers!.depth).toBe(2);
    expect(api!.x).toBeLessThan(handlers!.x);
    expect(api!.y).toBeLessThan(handlers!.y);
    expect(api!.x + api!.width).toBeGreaterThan(handlers!.x + handlers!.width);
    expect(api!.y + api!.height).toBeGreaterThan(handlers!.y + handlers!.height);
    expect(api!.count).toBe(2);
  });

  it("resolves a directory color id to a hex color", () => {
    const frames = buildGraphCanvasFrames([
      makeNode("api-a", "architecture/api", 320, 80, { data: { graph: "architecture/api", graphColor: "sky" } }),
    ], "architecture");

    expect(frames[0].color).toBe("#7baed1");
  });

  it("ignores nodes in the selected graph and in unrelated graphs", () => {
    const frames = buildGraphCanvasFrames([
      makeNode("root-a", "architecture", 0, 0),
      makeNode("external", "other/api", 400, 100),
    ], "architecture");

    expect(frames).toEqual([]);
  });

  it("returns no frames without a selected graph", () => {
    expect(buildGraphCanvasFrames([makeNode("api", "architecture/api", 0, 0)], "")).toEqual([]);
  });
});
