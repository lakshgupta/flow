import type { Node } from "@xyflow/react";

import type { GraphCanvasFlowNodeData } from "../types";

export type GraphCanvasDateLayoutMode = "timeline" | "calendar";

export type GraphCanvasDateColumnBox = {
  key: string;
  label: string;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
  unscheduled: boolean;
};

const COLUMN_PADDING = 24;
const COLUMN_HEADER_HEIGHT = 72;
const COLUMN_GAP = 48;
const ROW_GAP = 24;
const MIN_COLUMN_WIDTH = 340;

function scheduleValue(node: Node<GraphCanvasFlowNodeData>, mode: GraphCanvasDateLayoutMode): string {
  const start = (node.data.start ?? "").trim();
  const due = (node.data.due ?? "").trim();
  if (start === "" && due === "") {
    return "";
  }
  if (mode === "calendar") {
    return (start || due).slice(0, 7);
  }
  return start || due;
}

function columnKey(node: Node<GraphCanvasFlowNodeData>, mode: GraphCanvasDateLayoutMode): string {
  return scheduleValue(node, mode) || "__unscheduled__";
}

function formatColumnLabel(key: string, mode: GraphCanvasDateLayoutMode): string {
  if (key === "__unscheduled__") {
    return "Unscheduled";
  }
  if (mode === "calendar") {
    const [year, month] = key.split("-").map((part) => Number.parseInt(part, 10));
    if (Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12) {
      const date = new Date(Date.UTC(year, month - 1, 1));
      return date.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    }
  }
  return key;
}

function timelineLabel(node: Node<GraphCanvasFlowNodeData>): string | null {
  const start = (node.data.start ?? "").trim();
  const due = (node.data.due ?? "").trim();
  if (start !== "" && due !== "" && start !== due) {
    return `${start} → ${due}`;
  }
  return start || due || null;
}

function nodeColumnWidth(node: Node<GraphCanvasFlowNodeData>): number {
  return Math.max(MIN_COLUMN_WIDTH, (node.width ?? node.data.width ?? 288) + COLUMN_PADDING * 2);
}

function sortedNodeKeys(nodes: Node<GraphCanvasFlowNodeData>[], mode: GraphCanvasDateLayoutMode): string[] {
  const keys = new Set<string>();
  for (const node of nodes) {
    keys.add(columnKey(node, mode));
  }
  keys.delete("__unscheduled__");
  const sorted = [...keys].sort();
  if (nodes.some((node) => columnKey(node, mode) === "__unscheduled__")) {
    sorted.push("__unscheduled__");
  }
  return sorted;
}

function nodeSortValue(node: Node<GraphCanvasFlowNodeData>, mode: GraphCanvasDateLayoutMode): string {
  const start = (node.data.start ?? "").trim();
  const due = (node.data.due ?? "").trim();
  if (mode === "calendar") {
    return `${start || due || "9999-99-99"}|${due || "9999-99-99"}|${node.data.title}`;
  }
  return `${start || due || "9999-99-99"}|${node.data.title}`;
}

/**
 * Arranges nodes into date-based columns. Timeline columns are keyed by start
 * date (or due date when no start is set); calendar columns are keyed by month.
 * Nodes without task dates go to a trailing Unscheduled column.
 */
export function buildGraphCanvasDateLayout(
  nodes: Node<GraphCanvasFlowNodeData>[],
  mode: GraphCanvasDateLayoutMode,
): Node<GraphCanvasFlowNodeData>[] {
  const keys = sortedNodeKeys(nodes, mode);
  if (keys.length === 0) {
    return nodes;
  }

  const groups = new Map<string, Node<GraphCanvasFlowNodeData>[]>();
  for (const key of keys) {
    groups.set(key, []);
  }
  for (const node of nodes) {
    const key = columnKey(node, mode);
    const group = groups.get(key);
    if (group) {
      group.push(node);
    }
  }

  for (const key of keys) {
    const group = groups.get(key) ?? [];
    group.sort((a, b) => nodeSortValue(a, mode).localeCompare(nodeSortValue(b, mode)));
  }

  // Assign final positions per node without mutating the input array.
  const keyById = new Map<string, string>();
  for (const node of nodes) {
    keyById.set(node.id, columnKey(node, mode));
  }
  const rowIndexByColumn = new Map<string, number>();
  const keyX = new Map<string, number>();
  let xCursor = 0;
  for (const key of keys) {
    const group = groups.get(key) ?? [];
    const width = group.reduce((max, node) => Math.max(max, nodeColumnWidth(node)), MIN_COLUMN_WIDTH);
    keyX.set(key, xCursor);
    xCursor += width + COLUMN_GAP;
  }

  return nodes.map((node) => {
    const key = keyById.get(node.id) ?? "__unscheduled__";
    const rowIndex = rowIndexByColumn.get(key) ?? 0;
    rowIndexByColumn.set(key, rowIndex + 1);
    const height = node.height ?? node.data.height ?? 130;
    return {
      ...node,
      position: {
        x: (keyX.get(key) ?? 0) + COLUMN_PADDING,
        y: COLUMN_HEADER_HEIGHT + rowIndex * (height + ROW_GAP),
      },
    };
  });
}

/** Returns the visible column boxes for the date-layout backdrop. */
export function buildGraphCanvasDateColumnBoxes(
  nodes: Node<GraphCanvasFlowNodeData>[],
  mode: GraphCanvasDateLayoutMode,
): GraphCanvasDateColumnBox[] {
  const keys = sortedNodeKeys(nodes, mode);
  return keys.map((key) => {
    const group = nodes.filter((node) => columnKey(node, mode) === key);
    if (group.length === 0) {
      return {
        key,
        label: formatColumnLabel(key, mode),
        count: 0,
        x: 0,
        y: 0,
        width: MIN_COLUMN_WIDTH,
        height: COLUMN_HEADER_HEIGHT + 96,
        unscheduled: key === "__unscheduled__",
      };
    }
    const minX = Math.min(...group.map((node) => node.position.x));
    const maxRight = Math.max(
      ...group.map((node) => node.position.x + (node.width ?? node.data.width ?? 288)),
    );
    const maxBottom = Math.max(
      ...group.map((node) => node.position.y + (node.height ?? node.data.height ?? 130)),
    );
    let label = formatColumnLabel(key, mode);
    if (mode === "timeline" && key !== "__unscheduled__") {
      const labelNode = group.find((node) => (node.data.start || node.data.due));
      const rangeLabel = labelNode ? timelineLabel(labelNode) : null;
      if (rangeLabel) {
        label = rangeLabel;
      }
    }
    return {
      key,
      label,
      count: group.length,
      x: minX - COLUMN_PADDING,
      y: 0,
      width: maxRight - minX + COLUMN_PADDING * 2,
      height: maxBottom + COLUMN_PADDING,
      unscheduled: key === "__unscheduled__",
    };
  });
}
