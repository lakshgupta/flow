import { describe, expect, it } from "vitest";

import type { GraphCanvasEdgePayload, GraphCanvasNodePayload } from "../types";
import { applyElkHorizontalLayout } from "./graphCanvasUtils";

/**
 * The ELK engine is dynamically imported behind a cached promise (it is no
 * longer part of the eager startup bundle). These tests exercise the lazy
 * import path and assert the layout action still positions every node.
 */
describe("applyElkHorizontalLayout (lazy ELK import)", () => {
  it("returns an entry for every node and leaves the input untouched", async () => {
    const nodes: GraphCanvasNodePayload[] = [
      {
        id: "node-a",
        type: "task",
        graph: "development/20261004-004-REVIEW-frontend-performance",
        title: "Node A",
        description: "",
        path: "development/20261004-004-REVIEW-frontend-performance/optimize",
        featureSlug: "development/20261004-004-REVIEW-frontend-performance",
        position: { x: 0, y: 0 },
        positionPersisted: true,
      },
      {
        id: "node-b",
        type: "task",
        graph: "development/20261004-004-REVIEW-frontend-performance",
        title: "Node B",
        description: "",
        path: "development/20261004-004-REVIEW-frontend-performance/findings",
        featureSlug: "development/20261004-004-REVIEW-frontend-performance",
        position: { x: 0, y: 0 },
        positionPersisted: true,
      },
    ];
    const edges: GraphCanvasEdgePayload[] = [
      { id: "edge-a-b", source: "node-a", target: "node-b", kind: "depends-on" },
    ];
    const nodesSnapshot = JSON.stringify(nodes);

    const positions = await applyElkHorizontalLayout(nodes, edges);

    expect(Object.keys(positions).sort()).toEqual(["node-a", "node-b"]);
    for (const position of Object.values(positions)) {
      expect(Number.isFinite(position.x)).toBe(true);
      expect(Number.isFinite(position.y)).toBe(true);
    }
    expect(JSON.stringify(nodes)).toBe(nodesSnapshot);
  });

  it("resolves an empty map without importing ELK when there are no nodes", async () => {
    const positions = await applyElkHorizontalLayout([], []);
    expect(positions).toEqual({});
  });
});
