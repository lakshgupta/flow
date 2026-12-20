/**
 * Pure helpers for the canvas component frames.
 *
 * The canvas already scopes nodes by graph path: selecting `architecture`
 * shows documents from `architecture`, `architecture/api`, and
 * `architecture/api/handlers`. Component frames turn that hierarchy into
 * nested containers so a canvas can read as an architecture diagram
 * ("one component containing multiple components") without persisting any
 * extra grouping state.
 */

import { graphDirectoryColorHex } from "./graphColors";

export type GraphCanvasFrameNode = {
  id: string;
  position: { x: number; y: number };
  width?: number | null;
  height?: number | null;
  data: {
    graph: string;
    graphColor?: string;
  };
};

export type GraphCanvasFrame = {
  /** Full graph path of the component, e.g. `architecture/api`. */
  id: string;
  /** Last path segment, humanized for the frame label. */
  label: string;
  /** 1-based nesting depth below the selected graph. */
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Number of documents inside this component, including nested ones. */
  count: number;
  /** Graph directory color inherited from the component's first child. */
  color?: string;
};

const FRAME_PADDING_X = 28;
const FRAME_PADDING_TOP = 48;
const FRAME_PADDING_BOTTOM = 24;

type Bounds = { left: number; top: number; right: number; bottom: number };

type FrameDraft = {
  id: string;
  label: string;
  depth: number;
  parentId: string | null;
  bounds: Bounds;
  /** Padded rectangle including nested child frames, filled deepest-first. */
  frameBounds?: Bounds;
  count: number;
  color?: string;
};

function emptyBounds(): Bounds {
  return { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
}

function addRect(bounds: Bounds, left: number, top: number, width: number, height: number): Bounds {
  return {
    left: Math.min(bounds.left, left),
    top: Math.min(bounds.top, top),
    right: Math.max(bounds.right, left + width),
    bottom: Math.max(bounds.bottom, top + height),
  };
}

function unionBounds(left: Bounds, right: Bounds): Bounds {
  return {
    left: Math.min(left.left, right.left),
    top: Math.min(left.top, right.top),
    right: Math.max(left.right, right.right),
    bottom: Math.max(left.bottom, right.bottom),
  };
}

function isFiniteBounds(bounds: Bounds): boolean {
  return Number.isFinite(bounds.left) && Number.isFinite(bounds.top) && Number.isFinite(bounds.right) && Number.isFinite(bounds.bottom);
}

function humanizeSegment(segment: string): string {
  const spaced = segment.replace(/[-_]+/g, " ").trim();
  if (spaced === "") {
    return segment;
  }
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function relativeSegments(graphPath: string, selectedGraph: string): string[] {
  const trimmedGraph = graphPath.trim();
  const trimmedSelected = selectedGraph.trim();
  if (trimmedSelected === "" || !trimmedGraph.startsWith(`${trimmedSelected}/`)) {
    return [];
  }
  return trimmedGraph.slice(trimmedSelected.length + 1).split("/").filter((segment) => segment !== "");
}

/**
 * buildGraphCanvasFrames nests component frames by graph path.
 *
 * Deepest components are measured first, then each ancestor unions its direct
 * children's frames before adding its own padding. That ordering is what makes
 * a parent frame visibly contain its child frame instead of collapsing onto the
 * same rectangle.
 */
export function buildGraphCanvasFrames(
  nodes: GraphCanvasFrameNode[],
  selectedGraph: string,
): GraphCanvasFrame[] {
  const drafts = new Map<string, FrameDraft>();
  const selected = selectedGraph.trim();
  if (selected === "") {
    return [];
  }

  for (const node of nodes) {
    const segments = relativeSegments(node.data.graph, selected);
    if (segments.length === 0) {
      continue;
    }

    const width = Math.max(0, node.width ?? 0);
    const height = Math.max(0, node.height ?? 0);

    for (let index = 1; index <= segments.length; index += 1) {
      const id = `${selected}/${segments.slice(0, index).join("/")}`;
      const parentId = index === 1 ? null : `${selected}/${segments.slice(0, index - 1).join("/")}`;
      const existing = drafts.get(id) ?? {
        id,
        label: humanizeSegment(segments[index - 1]),
        depth: index,
        parentId,
        bounds: emptyBounds(),
        count: 0,
        color: undefined,
      };

      existing.bounds = addRect(existing.bounds, node.position.x, node.position.y, width, height);
      existing.count += 1;
      // graphColor is normally a directory color id (for example "sky"), not a
      // CSS color. Frames pass it straight into --graph-frame-color, so resolve
      // the id to a hex value first; otherwise color-mix() rejects the color
      // and the frame border and fill disappear.
      const rawColor = node.data.graphColor ?? "";
      if (existing.color === undefined && rawColor !== "") {
        existing.color = graphDirectoryColorHex(rawColor) ?? rawColor;
      }
      drafts.set(id, existing);
    }
  }

  if (drafts.size === 0) {
    return [];
  }

  const ordered = Array.from(drafts.values()).sort((left, right) => right.depth - left.depth);

  for (const draft of ordered) {
    let content = draft.bounds;
    for (const candidate of drafts.values()) {
      if (candidate.parentId !== draft.id || candidate.frameBounds === undefined) {
        continue;
      }
      content = unionBounds(content, candidate.frameBounds);
    }
    if (!isFiniteBounds(content)) {
      continue;
    }
    draft.frameBounds = {
      left: content.left - FRAME_PADDING_X,
      top: content.top - FRAME_PADDING_TOP,
      right: content.right + FRAME_PADDING_X,
      bottom: content.bottom + FRAME_PADDING_BOTTOM,
    };
  }

  return ordered
    .filter((draft): draft is FrameDraft & { frameBounds: Bounds } => draft.frameBounds !== undefined)
    .sort((left, right) => left.depth - right.depth)
    .map((draft) => ({
      id: draft.id,
      label: draft.label,
      depth: draft.depth,
      x: Math.round(draft.frameBounds.left),
      y: Math.round(draft.frameBounds.top),
      width: Math.round(draft.frameBounds.right - draft.frameBounds.left),
      height: Math.round(draft.frameBounds.bottom - draft.frameBounds.top),
      count: draft.count,
      color: draft.color,
    }));
}
