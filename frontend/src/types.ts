import type { ReactNode } from "react";

import type { FlowBlock } from "./blockEditor/markdownCodec";

export type WorkspaceResponse = {
  scope: string;
  workspacePath: string;
  workspaces?: { scope: string; workspacePath: string }[];
  workspaceSelectionEnabled?: boolean;
  flowPath: string;
  configPath: string;
  indexPath: string;
  homePath: string;
  guiPort: number;
  appearance: "light" | "dark" | "solarized-dark" | "system";
  panelWidths: {
    leftRatio: number;
    rightRatio: number;
  };
  appVersion?: string;
  licenseText?: string;
  copyrightText?: string;
};

export type HomeResponse = {
  id: string;
  type: string;
  title: string;
  description: string;
  path: string;
  body: string;
  /** Last-updated timestamp, echoed back as `baseUpdatedAt` when saving so a
   * stale home copy cannot silently revert a newer commit. */
  updatedAt?: string;
  /** Durable document revision, used to detect external changes and as the
   * exact base precondition on save. */
  revision?: number;
  /** Editor.js block JSON as stored; the editor loads it directly instead of parsing body. */
  blocks?: FlowBlock[];
  inlineReferences?: InlineReference[];
};

export type CalendarDocumentResponse = {
  id: string;
  type: string;
  graph: string;
  title: string;
  path: string;
  body: string;
};

export type GraphTreeNodeData = {
  graphPath: string;
  displayName: string;
  directCount: number;
  totalCount: number;
  hasChildren: boolean;
  countLabel: string;
  color?: string;
  canvasDisabled?: boolean;
  /** Persisted edge-type violation counts, scoped to this graph and its sub-graphs. */
  errorCount?: number;
  warningCount?: number;
  files: GraphTreeFileData[];
};

export type GraphTreeAttachmentData = {
  name: string;
  url: string;
  kind: "pdf" | "attachment";
  /** Occurrence among blocks that point at the same URL (0-based). */
  index?: number;
};

export type GraphTreeFileData = {
  id: string;
  type: string;
  title: string;
  path: string;
  fileName: string;
  /** Task lifecycle status for task documents; empty for every other type. */
  status?: string;
  /** Per-node color override (a GraphDirectoryColorId such as "rose" or "sky"). Empty string means no override. */
  color?: string;
  /** Attachment blocks embedded in this node, in document order. */
  attachments?: GraphTreeAttachmentData[];
};

export type GraphTreeResponse = {
  home: HomeResponse;
  graphs: GraphTreeNodeData[];
};

export type NodeLink = {
  node: string;
  context?: string;
  relationships?: string[];
};

export type InlineReference = {
  token: string;
  raw: string;
  targetId: string;
  targetType: string;
  targetGraph: string;
  targetTitle: string;
  targetPath: string;
  targetBreadcrumb: string;
};

export type ReferenceTargetResponse = {
  id: string;
  type: string;
  graph: string;
  title: string;
  path: string;
  breadcrumb: string;
};

/** A document that references another document, newest-updated first. */
export type Backlink = {
  id: string;
  type: string;
  graph: string;
  title: string;
  path: string;
};

export type DocumentResponse = {
  id: string;
  type: string;
  featureSlug: string;
  graph: string;
  title: string;
  description: string;
  path: string;
  tags?: string[];
  createdAt?: string;	updatedAt?: string;
  /** Durable document revision, used to detect external changes and as the
   * exact base precondition on save. */
  revision?: number;
	body: string;
	/** Editor.js block JSON as stored; the editor loads it directly instead of parsing body. */
	blocks?: FlowBlock[];
	status?: string;
  /** Optional task scheduling dates (YYYY-MM-DD). */
  start?: string;
  due?: string;
  links?: NodeLink[];
  name?: string;
  env?: Record<string, string>;
  run?: string;
  /** Per-node color override (a GraphDirectoryColorId such as "rose" or "sky"). Empty string means no override. */
  color?: string;
  relatedNoteIds?: string[];
  incomingLinks?: NodeLink[];
  inlineReferences?: InlineReference[];
};

export type SearchResult = {
  id: string;
  type: string;
  description: string;
  featureSlug: string;
  graph: string;
  title: string;
  path: string;
  snippet: string;
};

export type DocumentFormState = {
  title: string;
  graph: string;
  tags: string;
  description: string;
  body: string;
  /** Canonical Editor.js block JSON for this document (absent for command nodes,
   *  whose body is Taskfile YAML rather than rich text). */
  blocks?: FlowBlock[];
  status: string;
  start: string;
  due: string;
  links: string;
  name: string;
  env: string;
  run: string;
  /** Per-node color override (a GraphDirectoryColorId such as "rose" or "sky"). Empty string means no override. */
  color: string;
};

export type HomeFormState = {
  title: string;
  description: string;
  body: string;
  /** Canonical Editor.js block JSON for the home document. */
  blocks?: FlowBlock[];
};

export type DocumentSnapshot = {
  id: string;
  exists: boolean;
  revision: number;
  updatedAt?: string;
};

/** A queued external update that overlaps local unsaved edits. The user must
 *  choose between the local draft and the server copy before autosave resumes. */
export type PendingDocumentConflict = {
  kind: "document";
  documentId: string;
  title: string;
  externalRevision: number;
  externalUpdatedAt?: string;
  serverDocument?: DocumentResponse;
  localState: DocumentFormState;
};

export type PendingHomeConflict = {
  kind: "home";
  documentId: "home";
  title: string;
  externalRevision: number;
  externalUpdatedAt?: string;
  serverDocument?: HomeResponse;
  localState: HomeFormState;
};

export type PendingConflict = PendingDocumentConflict | PendingHomeConflict;

export type DeleteDocumentResponse = {
  deleted: boolean;
  id: string;
  path: string;
  strippedReferences?: string[];
};

export type WorkspaceSnapshot = {
  workspaceData: WorkspaceResponse;
  graphTreeData: GraphTreeResponse;
};

export type SurfaceState =
  | { kind: "home" }
  | { kind: "inbox" }
  | { kind: "graph"; graphPath: string }
  | { kind: "pinned" };

/** One pinned block row on the Pinned page. */
export type PinnedBlock = {
  documentId: string;
  documentTitle: string;
  documentPath: string;
  graph: string;
  blockId: string;
  blockType: string;
  blockMarker?: string;
  snippet: string;
  blockCreatedAt: string;
  pinnedAt: string;
};

/** One page of pinned blocks, newest-created first. */
export type PinnedPage = {
  items: PinnedBlock[];
  total: number;
  offset: number;
  limit: number;
};

export type GraphCanvasPosition = {
  x: number;
  y: number;
};

export type GraphCanvasViewport = {
  x: number;
  y: number;
  zoom: number;
};

export type GraphCanvasLayerGuide = {
  layer: number;
  x: number;
};

export type GraphCanvasLayerGuidance = {
  magneticThresholdPx: number;
  guides: GraphCanvasLayerGuide[];
};

export type GraphCanvasNodePayload = {
  id: string;
  type: string;
  shape?: string;
  graph: string;
  title: string;
  description: string;
  path: string;
  previewKind?: "image" | "pdf" | "file";
  previewURL?: string;
  previewName?: string;
  previewAssetCount?: number;
  featureSlug: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
  /** Per-node color override (a GraphDirectoryColorId such as "rose" or "sky"). Empty string means no override. */
  nodeColor?: string;
  /** Task status (e.g. "Ready", "Running", "Done", "Success", "Failed", "Interrupted"). Only set for task nodes. */
  status?: string;
  /** Optional task scheduling dates (YYYY-MM-DD). */
  start?: string;
  due?: string;
  position: GraphCanvasPosition;
  positionPersisted: boolean;
  width?: number;
  height?: number;
  zIndex?: number;
};

export type GraphCanvasEdgePayload = {
  id: string;
  source: string;
  target: string;
  kind: string;
  context?: string;
  relationships?: string[];
};

/** One manual canvas section: a named group of node ids drawn as a container. */
export type GraphCanvasSectionPayload = {
  id: string;
  title: string;
  nodeIds: string[];
};

export type GraphCanvasResponse = {
  selectedGraph: string;
  availableGraphs: string[];
  layerGuidance: GraphCanvasLayerGuidance;
  nodes: GraphCanvasNodePayload[];
  edges: GraphCanvasEdgePayload[];
  sections: GraphCanvasSectionPayload[];
  viewport: GraphCanvasViewport | null;
};

export type GraphCanvasResponseWire = {
  selectedGraph?: string;
  availableGraphs?: string[] | null;
  layerGuidance?: {
    magneticThresholdPx?: number;
    guides?: GraphCanvasLayerGuide[] | null;
  } | null;
  nodes?: GraphCanvasNodePayload[] | null;
  edges?: GraphCanvasEdgePayload[] | null;
  sections?: GraphCanvasSectionPayload[] | null;
  viewport?: GraphCanvasViewport | null;
};

export type GraphLayoutPositionPayload = {
  documentId: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  zIndex?: number;
};

export type GraphLayoutResponse = {
  graph: string;
  positions: GraphLayoutPositionPayload[];
  viewport?: GraphCanvasViewport;
};

export type CreateDocumentPayload = {
  type: string;
  featureSlug: string;
  fileName: string;
  id: string;
  graph: string;
  title: string;
  description: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  body: string;
  blocks?: FlowBlock[];
  status?: string;
  links?: NodeLink[];
  name?: string;
  env?: Record<string, string>;
  run?: string;
};

export type GraphCreateType = "note" | "task" | "command";

export type GraphFileUploadFailure = {
  file: string;
  error: string;
};

export type GraphFileUploadResponse = {
  created: DocumentResponse[];
  failed?: GraphFileUploadFailure[];
};

export type GraphCanvasFlowNodeData = {
  label: ReactNode;
  id: string;
  type: string;
  shape: string;
  title: string;
  description: string;
  graph: string;
  graphColor?: string;
  /** Per-node color override; takes precedence over graphColor when set. */
  nodeColor?: string;
  previewKind?: "image" | "pdf" | "file";
  previewURL?: string;
  previewName?: string;
  previewAssetCount?: number;
  featureSlug: string;
  fileName: string;
  /** Task status (e.g. "Ready", "Running", "Done"). Only set for task nodes. */
  status?: string;
  /** Optional task scheduling dates (YYYY-MM-DD). */
  start?: string;
  due?: string;
  positionPersisted: boolean;
  width: number;
  height: number;
  baseHeight: number;
  zIndex: number;
  isExpanded: boolean;
  isCanvasSelected: boolean;
  isPanelDocument: boolean;
};

export type GraphCanvasFlowNodeInput = Omit<GraphCanvasFlowNodeData, "label">;

export type GraphCanvasLayoutMode = "user" | "horizontal" | "timeline" | "calendar";

export type EdgeTypeSeverity = "error" | "warning";

export type EdgeTypeViolation = {
  path: string;
  graph: string;
  fromID: string;
  fromType: string;
  toID: string;
  toType: string;
  relationship: string;
  severity: EdgeTypeSeverity;
  message: string;
  /** Relationship tags that resolve this violation when swapped in for `relationship` (empty means remove the tag). */
  fixTags?: string[];
};

export type GraphValidationResponse = {
  graph: string;
  violations: EdgeTypeViolation[];
  errorCount: number;
  warningCount: number;
};
