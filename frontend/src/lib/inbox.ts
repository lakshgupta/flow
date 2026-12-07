import type { GraphTreeNodeData, GraphTreeResponse } from "../types";

/** The dedicated graph that holds unfiled quick captures. */
export const INBOX_GRAPH_PATH = "inbox";

/** Inbox and any sub-graphs under it are system storage, not content the tree should list twice. */
export function isInboxGraphPath(graphPath: string): boolean {
  return graphPath === INBOX_GRAPH_PATH || graphPath.startsWith(`${INBOX_GRAPH_PATH}/`);
}

export type InboxItem = {
  id: string;
  type: string;
  title: string;
  path: string;
  fileName: string;
  graph: string;
  color?: string;
};

/** Documents waiting in the inbox, newest-first tree order preserved. */
export function buildInboxItems(graphTree: GraphTreeResponse | null): InboxItem[] {
  const graph = graphTree?.graphs.find((candidate) => candidate.graphPath === INBOX_GRAPH_PATH);
  if (graph === undefined) return [];

  return graph.files.map((file) => ({
    id: file.id,
    type: file.type,
    title: file.title,
    path: file.path,
    fileName: file.fileName,
    graph: graph.graphPath,
    color: file.color,
  }));
}

/** Count used by the sidebar badge; falls back to the loaded direct files. */
export function inboxItemCount(graphTree: GraphTreeResponse | null): number {
  const graph = graphTree?.graphs.find((candidate) => candidate.graphPath === INBOX_GRAPH_PATH);
  if (graph === undefined) return 0;
  return graph.totalCount > 0 ? graph.totalCount : graph.files.length;
}

/** Destinations available for filing an inbox note. The inbox itself is excluded. */
export function inboxDestinationGraphs(graphs: GraphTreeNodeData[]): GraphTreeNodeData[] {
  return graphs.filter((graph) => !isInboxGraphPath(graph.graphPath));
}

const CAPTURE_TITLE_LIMIT = 80;

/**
 * A title from the first meaningful line, so quick capture can stay a single
 * text box. Markdown heading markers and wiki-link brackets are stripped.
 */
export function quickCaptureTitle(body: string): string {
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (firstLine === undefined) return "Untitled capture";

  const title = firstLine
    .replace(/^#{1,6}\s+/, "")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .trim();

  return title === "" ? "Untitled capture" : title.slice(0, CAPTURE_TITLE_LIMIT);
}

/**
 * A collision-resistant filename without asking the writer for one. The
 * random suffix keeps two captures in the same second from overwriting.
 */
export function quickCaptureFileName(now: Date = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/\.\d{3}Z$/, "")
    .replace(/[-:]/g, "")
    .replace("T", "-");
  const suffix = Math.random().toString(36).slice(2, 6);
  return `capture-${stamp}-${suffix}`;
}
