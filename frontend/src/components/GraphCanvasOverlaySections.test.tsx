import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Node } from "@xyflow/react";

import { GraphCanvasOverlaySections } from "./GraphCanvasOverlaySections";
import type { GraphCanvasFlowNodeData } from "../types";

function makeNode(id: string, x: number, y: number): Node<GraphCanvasFlowNodeData> {
  return {
    id,
    position: { x, y },
    width: 288,
    height: 130,
    data: { id } as GraphCanvasFlowNodeData,
  } as Node<GraphCanvasFlowNodeData>;
}

const nodes = [makeNode("note-1", 100, 100), makeNode("note-2", 500, 300)];
const sections = [{ id: "section-1", title: "Launch", nodeIds: ["note-1", "note-2"] }];
const viewport = { x: 0, y: 0, zoom: 1 };

describe("GraphCanvasOverlaySections", () => {
  it("renders one labelled container per visible section", () => {
    render(
      <GraphCanvasOverlaySections
        nodes={nodes}
        sections={sections}
        viewport={viewport}
        onRename={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Canvas section Launch")).toBeInTheDocument();
    expect(screen.getByLabelText("Rename section Launch")).toHaveValue("Launch");
    expect(document.querySelector('[data-section-id="section-1"]')).not.toBeNull();
  });

  it("renames a section on Enter and deletes it from the header", async () => {
    const onRename = vi.fn();
    const onDelete = vi.fn();
    const user = userEvent.setup();

    render(
      <GraphCanvasOverlaySections
        nodes={nodes}
        sections={sections}
        viewport={viewport}
        onRename={onRename}
        onDelete={onDelete}
      />,
    );

    const titleInput = screen.getByLabelText("Rename section Launch");
    await user.clear(titleInput);
    await user.type(titleInput, "Launch prep{Enter}");

    expect(onRename).toHaveBeenCalledWith("section-1", "Launch prep");

    await user.click(screen.getByRole("button", { name: "Delete section Launch" }));
    expect(onDelete).toHaveBeenCalledWith("section-1");
  });

  it("ignores blank rename drafts", async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();

    render(
      <GraphCanvasOverlaySections
        nodes={nodes}
        sections={sections}
        viewport={viewport}
        onRename={onRename}
        onDelete={vi.fn()}
      />,
    );

    const titleInput = screen.getByLabelText("Rename section Launch");
    await user.clear(titleInput);
    await user.tab();

    expect(onRename).not.toHaveBeenCalled();
  });
});
