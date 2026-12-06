import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { HomeCalendarPanel } from "./HomeCalendarPanel";

describe("HomeCalendarPanel", () => {
  it("shows matching entries from home and graph documents", () => {
    render(
      <HomeCalendarPanel
        documents={[
          {
            id: "home",
            type: "home",
            graph: "",
            title: "Home",
            path: "data/home.md",
            body: "Home entry [2026-04-19](#flow-date?date=2026-04-19&entry=1)\n",
          },
          {
            id: "note-1",
            type: "note",
            graph: "execution",
            title: "Overview",
            path: "data/content/execution/overview.md",
            body: "Execution entry [2026-04-19 09:30](#flow-date?date=2026-04-19&time=09%3A30&entry=1)\n",
          },
          {
            id: "task-1",
            type: "task",
            graph: "planning",
            title: "Plan",
            path: "data/content/planning/plan.md",
            body: "Planning entry [2026-04-20](#flow-date?date=2026-04-20&entry=1)\n",
          },
        ]}
        selectedDate="2026-04-19"
        onDateChange={vi.fn()}
      />
    );

    expect(screen.getByText("Workspace Home")).toBeInTheDocument();
    expect(screen.getByText("execution / Overview")).toBeInTheDocument();
    expect(screen.getByText("Home entry")).toBeInTheDocument();
    expect(screen.getByText("Execution entry")).toBeInTheDocument();
    expect(screen.queryByText("Planning entry")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /April 19/ })).toBeInTheDocument();
    expect(screen.getByLabelText("2 entries")).toHaveTextContent("2");
  });

  it("lists a block that carries a date and time entry", () => {
    render(
      <HomeCalendarPanel
        documents={[
          {
            id: "note-1",
            type: "note",
            graph: "execution",
            title: "Standup",
            path: "data/content/execution/standup.md",
            body: "Team sync [2026-04-19 09:30](#flow-date?date=2026-04-19&time=09%3A30&entry=1)\n",
          },
        ]}
        selectedDate="2026-04-19"
        onDateChange={vi.fn()}
      />
    );

    expect(screen.getByText("execution / Standup")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "09:30" })).toHaveAttribute(
      "href",
      "#flow-date?date=2026-04-19&time=09%3A30&entry=1",
    );

    expect(screen.getByText("09:30")).toBeInTheDocument();
  });

  it("groups entries from one document and shows times instead of repeating the date", () => {
    render(
      <HomeCalendarPanel
        documents={[
          {
            id: "note-1",
            type: "note",
            graph: "execution",
            title: "Standup",
            path: "data/content/execution/standup.md",
            body: "Team sync [2026-04-19 09:30](#flow-date?date=2026-04-19&time=09%3A30&entry=1)\n\nDesign review [2026-04-19](#flow-date?date=2026-04-19&entry=1)\n",
          },
        ]}
        selectedDate="2026-04-19"
        onDateChange={vi.fn()}
      />
    );

    expect(screen.getAllByText("execution / Standup")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "09:30" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All day" })).toBeInTheDocument();
    expect(screen.getByLabelText("2 entries")).toHaveTextContent("2");
  });

  it("ignores dates that are only mentioned in the content", () => {
    render(
      <HomeCalendarPanel
        documents={[
          {
            id: "note-1",
            type: "note",
            graph: "execution",
            title: "Notes",
            path: "data/content/execution/notes.md",
            body: "## 2026-04-19\nMeeting notes from 2026-04-19 about 2026-04-20.\n",
          },
        ]}
        selectedDate="2026-04-19"
        onDateChange={vi.fn()}
      />
    );

    expect(screen.queryByText("execution / Notes")).not.toBeInTheDocument();
    expect(screen.getByText("No entries for this day.")).toBeInTheDocument();
  });
});
