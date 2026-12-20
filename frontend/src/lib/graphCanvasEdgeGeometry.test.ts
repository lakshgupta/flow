import type { Node } from "@xyflow/react";
import { describe, expect, it } from "vitest";

import {
  resolveGraphCanvasEdgeGeometry,
  type GraphCanvasEdgeGeometryCacheEntry,
} from "./graphCanvasEdgeGeometry";
import type { GraphCanvasEdgePayload, GraphCanvasFlowNodeData } from "../types";

function makeNode(id: string, x: number, y: number): Node<GraphCanvasFlowNodeData> {
  return {
    id,
    position: { x, y },
    width: 288,
    height: 130,
    data: {
      label: null,
      id,
      type: "task",
      shape: "card",
      title: id,
      description: "",
      graph: "demo",
      featureSlug: "demo",
      fileName: `${id}.md`,
      positionPersisted: false,
      isCanvasSelected: false,
      isPanelDocument: false,
      width: 288,
      height: 130,
    },
  } as Node<GraphCanvasFlowNodeData>;
}

function makeEdge(source: string, target: string): GraphCanvasEdgePayload {
  return {
    id: `ref:${source}:${target}`,
    source,
    target,
    kind: "reference",
  };
}

function makeInput(nodes: Node<GraphCanvasFlowNodeData>[], edges: GraphCanvasEdgePayload[]) {
  return {
    edges,
    nodeById: new Map(nodes.map((node) => [node.id, node])),
    selectedCanvasNodeId: "",
    selectedEdgeId: "",
    edgeViolations: [],
    deletePendingEdgeId: "",
    cache: new Map<string, GraphCanvasEdgeGeometryCacheEntry>(),
  };
}

describe("graph canvas edge geometry cache", () => {
  const edges = [makeEdge("a", "b"), makeEdge("b", "c"), makeEdge("c", "d")];

  it("reuses every entry when nothing changed", () => {
    const input = makeInput([makeNode("a", 0, 0), makeNode("b", 400, 0), makeNode("c", 800, 0), makeNode("d", 1200, 0)], edges);

    const first = resolveGraphCanvasEdgeGeometry(input);
    const second = resolveGraphCanvasEdgeGeometry(input);

    expect(second).toHaveLength(3);
    first.forEach((item, index) => expect(second[index]).toBe(item));
    expect(input.cache.size).toBe(3);
  });

  it("rebuilds only the edges touching a moved node", () => {
    const input = makeInput([makeNode("a", 0, 0), makeNode("b", 400, 0), makeNode("c", 800, 0), makeNode("d", 1200, 0)], edges);
    const first = resolveGraphCanvasEdgeGeometry(input);

    input.nodeById.set("b", makeNode("b", 400, 240));
    const second = resolveGraphCanvasEdgeGeometry(input);

    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(second[2]).toBe(first[2]);
    expect(second[0].path).not.toBe(first[0].path);
  });

  it("rebuilds the edge path when an endpoint node is resized", () => {
    const input = makeInput([makeNode("a", 0, 600), makeNode("b", 500, 500)], [makeEdge("a", "b")]);
    const first = resolveGraphCanvasEdgeGeometry(input);
    const target = makeNode("b", 500, 500);

    input.nodeById.set("b", {
      ...target,
      height: 400,
      data: { ...target.data, height: 400 },
    });
    const second = resolveGraphCanvasEdgeGeometry(input);

    expect(second[0]).not.toBe(first[0]);
    expect(second[0].path).not.toBe(first[0].path);
    expect(second[0].bounds.bottom).toBe(900);
  });

  it("rebuilds visual state when the selection changes", () => {
    const input = makeInput([makeNode("a", 0, 0), makeNode("b", 400, 0)], [makeEdge("a", "b")]);
    const first = resolveGraphCanvasEdgeGeometry(input);

    input.selectedCanvasNodeId = "a";
    const second = resolveGraphCanvasEdgeGeometry(input);

    expect(second[0]).not.toBe(first[0]);
    expect(second[0].visual.isConnected).toBe(true);
    expect(first[0].visual.isConnected).toBe(false);
  });

  it("drops cache entries for edges that disappeared", () => {
    const input = makeInput([makeNode("a", 0, 0), makeNode("b", 400, 0)], edges);
    resolveGraphCanvasEdgeGeometry(input);

    input.edges = [makeEdge("a", "b")];
    const remaining = resolveGraphCanvasEdgeGeometry(input);

    expect(remaining).toHaveLength(1);
    expect(input.cache.size).toBe(1);
  });

  it("skips edges whose endpoints are missing", () => {
    const input = makeInput([makeNode("a", 0, 0)], edges);

    expect(resolveGraphCanvasEdgeGeometry(input)).toHaveLength(0);
  });

  it("records the endpoint bounds used for culling", () => {
    const input = makeInput([makeNode("a", 100, 50), makeNode("b", 500, 300)], [makeEdge("a", "b")]);
    const [geometry] = resolveGraphCanvasEdgeGeometry(input);

    expect(geometry.bounds).toEqual({ left: 100, top: 50, right: 788, bottom: 430 });
  });
});
