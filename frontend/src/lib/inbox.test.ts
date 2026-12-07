import { describe, expect, it, vi } from "vitest";

import type { GraphTreeResponse } from "../types";
import {
  INBOX_GRAPH_PATH,
  buildInboxItems,
  inboxDestinationGraphs,
  inboxItemCount,
  inboxTaskCount,
  isInboxGraphPath,
  isInboxTaskOpen,
  quickCaptureFileName,
  quickCaptureTitle,
} from "./inbox";

function makeTree(): GraphTreeResponse {
  return {
    home: {
      id: "home",
      type: "home",
      title: "Home",
      description: "",
      path: "home.md",
      body: "",
    },
    graphs: [
      {
        graphPath: "inbox",
        displayName: "inbox",
        directCount: 2,
        totalCount: 2,
        hasChildren: false,
        countLabel: "2 notes",
        files: [
          {
            id: "inbox/first",
            type: "note",
            title: "First thought",
            path: "inbox/first.md",
            fileName: "first.md",
          },
          {
            id: "inbox/second",
            type: "task",
            title: "Second thought",
            path: "inbox/second.md",
            fileName: "second.md",
            status: "Ready",
          },
        ],
      },
      {
        graphPath: "projects",
        displayName: "projects",
        directCount: 0,
        totalCount: 0,
        hasChildren: false,
        countLabel: "0 notes",
        files: [],
      },
    ],
  };
}

describe("inbox helpers", () => {
  it("identifies the inbox graph and its children", () => {
    expect(isInboxGraphPath(INBOX_GRAPH_PATH)).toBe(true);
    expect(isInboxGraphPath("inbox/archive")).toBe(true);
    expect(isInboxGraphPath("projects")).toBe(false);
    expect(isInboxGraphPath("inboxed")).toBe(false);
  });

  it("builds inbox rows from the direct files of the inbox graph", () => {
    const items = buildInboxItems(makeTree());

    expect(items.map((item) => item.id)).toEqual(["inbox/first", "inbox/second"]);
    expect(items[1]).toMatchObject({ graph: "inbox", fileName: "second.md", status: "Ready" });
    expect(buildInboxItems(null)).toEqual([]);
  });

  it("counts tasks and keeps notes out of the open-task filter", () => {
    const items = buildInboxItems(makeTree());

    expect(inboxTaskCount(items)).toBe(1);
    expect(isInboxTaskOpen({ type: "task", status: "Ready" })).toBe(true);
    expect(isInboxTaskOpen({ type: "task", status: "Running" })).toBe(true);
    expect(isInboxTaskOpen({ type: "task", status: "Done" })).toBe(false);
    expect(isInboxTaskOpen({ type: "task", status: "success" })).toBe(false);
    expect(isInboxTaskOpen({ type: "note", status: "Done" })).toBe(true);
  });

  it("uses the graph total for the sidebar badge", () => {
    expect(inboxItemCount(makeTree())).toBe(2);
    expect(inboxItemCount(null)).toBe(0);
  });

  it("excludes inbox graphs from filing destinations", () => {
    const destinations = inboxDestinationGraphs(makeTree().graphs);

    expect(destinations.map((graph) => graph.graphPath)).toEqual(["projects"]);
  });
});

describe("quick capture helpers", () => {
  it("derives a title from the first meaningful line", () => {
    expect(quickCaptureTitle("  \n## A thought about search\nBody")).toBe("A thought about search");
    expect(quickCaptureTitle("See [[the canvas]]")).toBe("See the canvas");
    expect(quickCaptureTitle("   ")).toBe("Untitled capture");
  });

  it("truncates very long titles", () => {
    expect(quickCaptureTitle("x".repeat(120))).toHaveLength(80);
  });

  it("generates a unique, filesystem-safe capture name", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.123456);
    const name = quickCaptureFileName(new Date("2026-12-06T13:14:15.000Z"));

    expect(name).toMatch(/^capture-20261206-131415-[a-z0-9]{4}$/);
    expect(name).toMatch(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/);
    vi.restoreAllMocks();
  });
});
