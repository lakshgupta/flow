import { describe, expect, it } from "vitest";
import type { Node } from "@xyflow/react";

import {
  buildGraphCanvasSectionBoxes,
  createGraphCanvasSection,
  normalizeGraphCanvasSections,
} from "./graphCanvasSections";
import type { GraphCanvasFlowNodeData } from "../types";

function makeNode(id: string, x: number, y: number, width = 288, height = 130): Node<GraphCanvasFlowNodeData> {
  return {
    id,
    position: { x, y },
    width,
    height,
    data: { id, width, height } as GraphCanvasFlowNodeData,
  } as Node<GraphCanvasFlowNodeData>;
}

describe("graph canvas sections", () => {
  it("unions member nodes into one padded container", () => {
    const boxes = buildGraphCanvasSectionBoxes(
      [makeNode("note-1", 100, 100), makeNode("note-2", 500, 300)],
      [{ id: "section-1", title: "Launch", nodeIds: ["note-1", "note-2"] }],
    );

    expect(boxes).toEqual([
      {
        id: "section-1",
        title: "Launch",
        count: 2,
        x: 72,
        y: 48,
        width: 744,
        height: 406,
      },
    ]);
  });

  it("skips sections whose members are not visible on this canvas", () => {
    const boxes = buildGraphCanvasSectionBoxes(
      [makeNode("note-1", 0, 0)],
      [
        { id: "section-1", title: "Visible", nodeIds: ["note-1"] },
        { id: "section-2", title: "Missing", nodeIds: ["note-9"] },
      ],
    );

    expect(boxes.map((box) => box.id)).toEqual(["section-1"]);
  });

  it("creates a section with a non-colliding default title", () => {
    const section = createGraphCanvasSection(
      [
        { id: "section-1", title: "Section 1", nodeIds: ["note-1"] },
        { id: "section-2", title: "Section 3", nodeIds: ["note-2"] },
      ],
      ["note-3", "note-4"],
    );

    expect(section.title).toBe("Section 4");
    expect(section.nodeIds).toEqual(["note-3", "note-4"]);
    expect(section.id).not.toBe("");
  });

  it("normalizes malformed sections and duplicate members", () => {
    expect(
      normalizeGraphCanvasSections([
        { id: " section-1 ", title: "  ", nodeIds: ["note-1", "note-1", " "] },
        { id: "section-2", title: "Empty", nodeIds: [] },
        { id: "section-1", title: "Duplicate id", nodeIds: ["note-2"] },
      ]),
    ).toEqual([{ id: "section-1", title: "Section", nodeIds: ["note-1"] }]);
    expect(normalizeGraphCanvasSections(null)).toEqual([]);
  });
});
