import { documentAttachmentsFromBlocks } from "./documentAttachments";
import { fileNameFromPath } from "./docUtils";
import type {
  DocumentResponse,
  GraphCanvasResponse,
  GraphTreeFileData,
  GraphTreeResponse,
  NodeLink,
} from "../types";

export const MIN_THREAD_PANEL_WIDTH_PX = 420;
export const THREAD_PANEL_VIEWPORT_MARGIN_PX = 112;
const DOCUMENT_FILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function clampThreadPanelWidth(width: number): number {
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
  const maxWidth = Math.max(MIN_THREAD_PANEL_WIDTH_PX, viewportWidth - THREAD_PANEL_VIEWPORT_MARGIN_PX);
  return Math.min(Math.max(width, MIN_THREAD_PANEL_WIDTH_PX), maxWidth);
}

export function isValidDocumentFileName(value: string): boolean {
  return DOCUMENT_FILE_NAME_PATTERN.test(value);
}

export function buildThreadAssetID(href: string, kind: "pdf" | "text"): string {
  return `asset:${kind}:${encodeURIComponent(href)}`;
}

export function stripMarkdownExtension(value: string): string {
  return value.endsWith(".md") ? value.slice(0, -3) : value;
}

export function remapGraphPath(path: string, currentPath: string, nextPath: string): string {
  if (path === currentPath) {
    return nextPath;
  }
  if (path.startsWith(currentPath + "/")) {
    return `${nextPath}${path.slice(currentPath.length)}`;
  }
  return path;
}

export function buildGraphTreeFile(document: DocumentResponse, previous?: GraphTreeFileData): GraphTreeFileData {
  const attachments = document.blocks !== undefined
    ? documentAttachmentsFromBlocks(document.blocks)
    : (previous?.attachments ?? []);
  return {
    id: document.id,
    type: document.type,
    title: document.title,
    path: document.path,
    fileName: fileNameFromPath(document.path),
    color: document.color,
    status: document.status,
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

export function updateGraphTreeDocumentEntry(graphTree: GraphTreeResponse | null, previousDocument: DocumentResponse, nextDocument: DocumentResponse): GraphTreeResponse | null {
  if (graphTree === null) {
    return graphTree;
  }

  if (previousDocument.graph !== nextDocument.graph) {
    return graphTree;
  }

  let changed = false;
  const nextGraphs = graphTree.graphs.map((graphNode) => {
    if (graphNode.graphPath !== nextDocument.graph) {
      return graphNode;
    }

    const nextFiles = graphNode.files.map((file) => {
      if (file.id !== nextDocument.id) {
        return file;
      }

      changed = true;
      return buildGraphTreeFile(nextDocument, file);
    });

    return changed ? { ...graphNode, files: nextFiles } : graphNode;
  });

  return changed ? { ...graphTree, graphs: nextGraphs } : graphTree;
}

export function updateGraphCanvasDocumentEntry(graphCanvas: GraphCanvasResponse | null, previousDocument: DocumentResponse, nextDocument: DocumentResponse): GraphCanvasResponse | null {
  if (graphCanvas === null) {
    return graphCanvas;
  }

  if (previousDocument.graph !== nextDocument.graph || graphCanvas.selectedGraph !== nextDocument.graph) {
    return graphCanvas;
  }

  let changed = false;
  const nextNodes = graphCanvas.nodes.map((node) => {
    if (node.id !== nextDocument.id) {
      return node;
    }

    changed = true;
    return {
      ...node,
      type: nextDocument.type,
      graph: nextDocument.graph,
      title: nextDocument.title,
      description: nextDocument.description,
      path: nextDocument.path,
      featureSlug: nextDocument.featureSlug,
      tags: nextDocument.tags,
      nodeColor: nextDocument.color,
      status: nextDocument.status,
      createdAt: nextDocument.createdAt,
      updatedAt: nextDocument.updatedAt,
    };
  });

  return changed ? { ...graphCanvas, nodes: nextNodes } : graphCanvas;
}

/** True when two link sets describe the same edges (order-insensitive). Used to
 *  decide whether a document save changed the canvas graph (edges), which the
 *  in-place node update cannot represent. */
export function nodeLinksEqual(left: DocumentResponse["links"] | undefined, right: DocumentResponse["links"] | undefined): boolean {
  const leftLinks = left ?? [];
  const rightLinks = right ?? [];
  if (leftLinks.length !== rightLinks.length) {
    return false;
  }

  const linkKey = (link: NodeLink): string => `${link.node}\u0001${link.context ?? ""}\u0001${(link.relationships ?? []).join(",")}`;
  const leftKeys = leftLinks.map(linkKey).sort();
  const rightKeys = rightLinks.map(linkKey).sort();
  return leftKeys.every((value, index) => value === rightKeys[index]);
}
