/**
 * Pure helpers for manual canvas sections.
 *
 * A section is only a named group of node ids. Its rectangle is derived from
 * the live positions of its members, so a section follows its nodes when they
 * are dragged and never stores a stale box in the database.
 */
import type { Node } from "@xyflow/react";

import type { GraphCanvasFlowNodeData, GraphCanvasSectionPayload } from "../types";

export type GraphCanvasSectionBox = {
  id: string;
  title: string;
  /** Number of member nodes that are currently visible on the canvas. */
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

const SECTION_PADDING_X = 28;
const SECTION_PADDING_TOP = 52;
const SECTION_PADDING_BOTTOM = 24;

export function graphCanvasSectionId(): string {
  return `section-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * createGraphCanvasSection builds a new section payload for a selection. The
 * default title keeps counting up and skips titles already in use.
 */
export function createGraphCanvasSection(
  existing: GraphCanvasSectionPayload[],
  nodeIds: string[],
): GraphCanvasSectionPayload {
  const usedTitles = new Set(existing.map((section) => section.title));
  let index = existing.length + 1;
  while (usedTitles.has(`Section ${index}`)) {
    index += 1;
  }

  return {
    id: graphCanvasSectionId(),
    title: `Section ${index}`,
    nodeIds: [...nodeIds],
  };
}

/**
 * normalizeGraphCanvasSections drops malformed sections and de-duplicates their
 * member ids so the canvas never renders a half-valid payload.
 */
export function normalizeGraphCanvasSections(
  sections: GraphCanvasSectionPayload[] | null | undefined,
): GraphCanvasSectionPayload[] {
  const normalized: GraphCanvasSectionPayload[] = [];
  const seen = new Set<string>();

  for (const section of sections ?? []) {
    const id = (section?.id ?? "").trim();
    if (id === "" || seen.has(id)) {
      continue;
    }

    const title = (section?.title ?? "").trim();
    const nodeIds: string[] = [];
    for (const rawNodeId of section?.nodeIds ?? []) {
      const nodeId = (rawNodeId ?? "").trim();
      if (nodeId !== "" && !nodeIds.includes(nodeId)) {
        nodeIds.push(nodeId);
      }
    }
    if (nodeIds.length === 0) {
      continue;
    }

    seen.add(id);
    normalized.push({ id, title: title === "" ? "Section" : title, nodeIds });
  }

  return normalized;
}

/**
 * buildGraphCanvasSectionBoxes unions the visible members of each section into
 * one padded rectangle. Sections whose members are all outside the current
 * graph scope are skipped rather than drawn at a stale location.
 */
export function buildGraphCanvasSectionBoxes(
  nodes: Node<GraphCanvasFlowNodeData>[],
  sections: GraphCanvasSectionPayload[],
): GraphCanvasSectionBox[] {
  const boxes: GraphCanvasSectionBox[] = [];

  for (const section of sections) {
    const memberIds = new Set(section.nodeIds);
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    let count = 0;

    for (const node of nodes) {
      if (!memberIds.has(node.id)) {
        continue;
      }

      const width = node.width ?? node.data?.width ?? 0;
      const height = node.height ?? node.data?.height ?? 0;
      left = Math.min(left, node.position.x);
      top = Math.min(top, node.position.y);
      right = Math.max(right, node.position.x + width);
      bottom = Math.max(bottom, node.position.y + height);
      count += 1;
    }

    if (count === 0) {
      continue;
    }

    boxes.push({
      id: section.id,
      title: section.title,
      count,
      x: Math.round(left - SECTION_PADDING_X),
      y: Math.round(top - SECTION_PADDING_TOP),
      width: Math.round(right - left + SECTION_PADDING_X * 2),
      height: Math.round(bottom - top + SECTION_PADDING_TOP + SECTION_PADDING_BOTTOM),
    });
  }

  return boxes;
}
