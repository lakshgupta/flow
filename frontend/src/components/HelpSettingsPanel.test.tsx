import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { HELP_TOPICS } from "../lib/helpContent";
import { HelpSettingsPanel } from "./HelpSettingsPanel";

vi.mock("../lib/print-diagrams", () => ({
  renderPrintDiagrams: vi.fn(async (html: string) => html),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
});

describe("HelpSettingsPanel", () => {
  it("renders the topic index and every help section with a Mermaid diagram", () => {
    render(<HelpSettingsPanel />);

    const index = screen.getByRole("navigation", { name: "Help index" });
    expect(index).toBeInTheDocument();
    for (const topic of HELP_TOPICS) {
      expect(screen.getByRole("heading", { level: 3, name: topic.title })).toBeInTheDocument();
      expect(topic.body).toContain("```mermaid");
      expect(screen.getByLabelText(`${topic.title} help`)).toBeInTheDocument();
    }
  });

  it("filters topics by title and summary", () => {
    render(<HelpSettingsPanel />);

    fireEvent.change(screen.getByLabelText("Filter help topics"), {
      target: { value: "mermaid" },
    });

    expect(screen.getByRole("heading", { level: 3, name: "Editor" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 3, name: "Tasks and planning" })).not.toBeInTheDocument();
  });

  it("shows an empty state when no topic matches", () => {
    render(<HelpSettingsPanel />);

    fireEvent.change(screen.getByLabelText("Filter help topics"), {
      target: { value: "no-such-topic" },
    });

    expect(screen.getByText(/No help topics match/)).toBeInTheDocument();
  });

  it("moves the active index entry when an index topic is clicked", () => {
    render(<HelpSettingsPanel />);

    const index = screen.getByRole("navigation", { name: "Help index" });
    const graphCanvasButton = within(index).getByRole("button", { name: "Graph canvas" });
    fireEvent.click(graphCanvasButton);

    expect(graphCanvasButton).toHaveAttribute("aria-current", "location");
  });
});
