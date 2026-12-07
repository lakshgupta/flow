import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";

import { InboxSurface } from "./InboxSurface";
import type { InboxItem } from "../lib/inbox";

const items: InboxItem[] = [
  {
    id: "inbox/note-1",
    type: "note",
    title: "First thought",
    path: "inbox/note-1.md",
    fileName: "note-1.md",
    graph: "inbox",
  },
  {
    id: "inbox/task-1",
    type: "task",
    title: "Second thought",
    path: "inbox/task-1.md",
    fileName: "task-1.md",
    graph: "inbox",
    status: "Ready",
  },
  {
    id: "inbox/task-2",
    type: "task",
    title: "Finished thought",
    path: "inbox/task-2.md",
    fileName: "task-2.md",
    graph: "inbox",
    status: "Done",
  },
];

function renderInbox(overrides?: Partial<ComponentProps<typeof InboxSurface>>) {
  const props = {
    items,
    destinations: [],
    taskCount: 2,
    showOpenTasksOnly: false,
    onToggleOpenTasks: vi.fn(),
    onCompleteItem: vi.fn(),
    onOpenItem: vi.fn(),
    onFileItem: vi.fn(),
    onCapture: vi.fn(),
    ...overrides,
  };

  render(<InboxSurface {...props} />);
  return props;
}

describe("InboxSurface", () => {
  it("offers Done only for open tasks and shows the completed status", () => {
    renderInbox();

    expect(screen.getByRole("button", { name: "Mark Second thought done" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark Finished thought done" })).toBeNull();
    expect(screen.getByText("Done")).toBeInTheDocument();
    expect(screen.getByText("Ready")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark First thought done/ })).toBeNull();
  });

  it("marks a task done through the row action", async () => {
    const props = renderInbox();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Mark Second thought done" }));

    expect(props.onCompleteItem).toHaveBeenCalledWith(items[1]);
  });

  it("toggles the open-task filter", async () => {
    const props = renderInbox({ showOpenTasksOnly: true });
    const user = userEvent.setup();

    const toggle = screen.getByRole("button", { name: /Open tasks only/ });
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    await user.click(toggle);

    expect(props.onToggleOpenTasks).toHaveBeenCalledTimes(1);
  });

  it("keeps the filter available when it hides every row", () => {
    renderInbox({ items: [], showOpenTasksOnly: true, taskCount: 2 });

    expect(screen.getByRole("button", { name: /Open tasks only/ })).toBeInTheDocument();
    expect(screen.getByText("All captured tasks are done.")).toBeInTheDocument();
  });
});
