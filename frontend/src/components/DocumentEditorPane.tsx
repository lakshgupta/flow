import { memo, type CSSProperties, type RefObject } from "react";
import { Maximize2, Minimize2, Printer, Trash2, X } from "lucide-react";

import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { CommandTasksPanel } from "./CommandTasksPanel";
import { RichTextEditor, type RichTextEditorHandle } from "./editor/RichTextEditor";

import { commandBodyFromEditorDraft, commandTaskfileInSection, formatDocumentType, isDocumentBodyChangeMeaningful } from "../lib/docUtils";
import { TASK_STATUS_OPTIONS } from "../lib/graphCanvasUtils";
import type { FlowBlock } from "../blockEditor/markdownCodec";
import type { DocumentFormState, DocumentResponse } from "../types";

export type DocumentLinkDetail = {
	nodeId: string;
	context: string;
	graphPath: string;
};

export type DocumentEditorPaneActions = {
	toggleMaximize: () => void;
	openDeleteDialog: () => void;
	exportPdf: () => void;
	closeDocument: () => void;
	updateFormField: (field: keyof DocumentFormState, value: string) => void;
	/** Canonical block-JSON write for the active document. */
	updateBlocks: (blocks: FlowBlock[]) => void;
	openInlineReference: (documentId: string, graphPath: string) => void;
	openDate: (date: string) => void;
	openThreadAsset: (assetHref: string, assetName: string, kind: "pdf" | "text") => void;
	clearEditorScrollTarget: () => void;
	handleFilesDrop: (files: FileList | File[]) => void;
	inspectDocument: (documentId: string, graphPath: string) => void;
	/** Flush pending debounced editor saves to disk. Awaited before a command
	 * run starts so the backend executes the saved Markdown, not the last
	 * autosaved snapshot of the Taskfile. */
	flushPendingSaves: () => Promise<void>;
};

export type DocumentEditorPaneProps = {
	selectedDocument: DocumentResponse | null;
	formState: DocumentFormState;
	panelError: string;
	mutationError: string;
	mutationSuccess: string;
	savingDocument: boolean;
	deletingDocument: boolean;
	isMaximized: boolean;
	tintColor?: string;
	tintStyle?: CSSProperties;
	outgoingLinks: DocumentLinkDetail[];
	incomingLinks: DocumentLinkDetail[];
	rightRailDocumentEditorRef: RefObject<RichTextEditorHandle | null>;
	editorScrollTarget: string | null;
	actions: DocumentEditorPaneActions;
	/** Run id to adopt as the active run in the command tasks panel. */
	commandRunId?: string;
	searchQuery?: string;
	searchIndex?: number;
};

function DocumentEditorPaneComponent({
	selectedDocument,
	formState,
	panelError,
	mutationError,
	mutationSuccess,
	savingDocument,
	deletingDocument,
	isMaximized,
	tintColor,
	tintStyle,
	outgoingLinks,
	incomingLinks,
	rightRailDocumentEditorRef,
	editorScrollTarget,
	actions,
	commandRunId = "",
	searchQuery = "",
	searchIndex = 0,
}: DocumentEditorPaneProps) {
	return (
		<div
			className={`sidebar-document-panel${tintColor ? " sidebar-document-panel-tinted" : ""}`}
			style={tintStyle}
			aria-label="Graph node document panel"
		>
			<div className="sidebar-document-toolbar">
				<div className="center-document-toolbar-leading">
					{selectedDocument !== null && (
						<>
							<Badge variant="outline" className="center-document-type-badge">{formatDocumentType(selectedDocument.type)}</Badge>
							{selectedDocument.type === "task" ? (
								<select
									className="center-document-status-select"
									value={formState.status}
									onChange={(event) => actions.updateFormField("status", event.target.value)}
									aria-label="Task status"
								>
									<option value="">No status</option>
									{TASK_STATUS_OPTIONS.map((status) => (
										<option key={status} value={status}>{status}</option>
									))}
									{formState.status.trim() !== "" && !TASK_STATUS_OPTIONS.includes(formState.status as (typeof TASK_STATUS_OPTIONS)[number]) ? (
										<option value={formState.status}>{formState.status}</option>
									) : null}
								</select>
							) : null}
						</>
					)}
					{savingDocument && <span className="home-save-success">Saving…</span>}
				</div>
				<div className="sidebar-document-toolbar-actions">
					<Button
						onClick={actions.toggleMaximize}
						type="button"
						variant="ghost"
						size="sm"
						aria-label={isMaximized ? "Minimize right pane" : "Maximize right pane"}
					>
						{isMaximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
					</Button>
					{selectedDocument !== null && (
						<>
							<Button
								onClick={actions.exportPdf}
								disabled={deletingDocument}
								type="button"
								variant="ghost"
								size="sm"
								aria-label="Export as PDF"
								title="Export as PDF"
							>
								<Printer size={16} />
							</Button>
							<Button onClick={actions.openDeleteDialog} disabled={deletingDocument} type="button" variant="ghost" size="sm">
								<Trash2 size={16} />
							</Button>
						</>
					)}
					<Button
						onClick={actions.closeDocument}
						type="button"
						variant="ghost"
						size="sm"
						aria-label="Close document"
					>
						<X size={16} />
					</Button>
				</div>
			</div>

			{panelError !== "" ? <p className="status-line status-line-error">{panelError}</p> : null}
			{mutationError !== "" ? <p className="status-line status-line-error">{mutationError}</p> : null}
			{mutationSuccess !== "" ? <p className="status-line status-line-success">{mutationSuccess}</p> : null}

			{selectedDocument === null ? (
				<div className="detail-empty">
					<p>Loading document content.</p>
				</div>
			) : (
				<div
					className="sidebar-document-layout"
					aria-label="Graph node document"
					onDragEnter={(event) => { event.preventDefault(); }}
					onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }}
					onDrop={(event) => {
						event.preventDefault();
						const files = event.dataTransfer.files;
						if (!files || files.length === 0) {
							return;
						}
						actions.handleFilesDrop(files);
					}}
				>
					<div className="home-document">
						<div className="home-document-header">
							<input
								className="home-document-title"
								placeholder="Document title"
								value={formState.title}
								onChange={(event) => actions.updateFormField("title", event.target.value)}
								aria-label="Document title"
							/>
							<input
								className="home-document-description"
								placeholder="Add a brief description…"
								value={formState.description}
								onChange={(event) => actions.updateFormField("description", event.target.value)}
								aria-label="Document description"
							/>
						</div>
						<div
							className="home-document-body sidebar-document-body"
							onDrop={(event) => {
								// Prevent drops handled by ProseKit's internal image/file upload
								// handler from bubbling up to sidebar-document-layout's drop
								// handler, which would otherwise also process the file and
								// create a duplicate graph document.
								event.stopPropagation();
							}}
						>
							{selectedDocument.type === "command" ? (
								<RichTextEditor
									ariaLabel="Taskfile YAML editor"
									documentPath={selectedDocument.path}
									inlineReferences={selectedDocument.inlineReferences}
									onChange={(value) => {
									// The editor shows only the fenced YAML block; recompose the
									// full body (preserving the persisted Output section) so a
									// YAML edit never drops run history and the saved file keeps
									// the composed shape the run path executes.
									const nextBody = commandBodyFromEditorDraft(value, formState.body);
									if (nextBody !== formState.body) {
										actions.updateFormField("body", nextBody);
									} else if (isDocumentBodyChangeMeaningful(formState.body, value)) {
										actions.updateFormField("body", value);
									}
									}}
									onReferenceOpen={(documentId, graphPath) => actions.openInlineReference(documentId, graphPath)}
									onDateOpen={actions.openDate}
									onAssetOpenInThread={(assetHref, assetName, kind) => {
										actions.openThreadAsset(assetHref, assetName, kind);
									}}
									referenceLookupGraph={selectedDocument.graph}
									ref={rightRailDocumentEditorRef}
									onScrollCompleted={actions.clearEditorScrollTarget}
									placeholder="Edit the Taskfile YAML in the code block"
									scrollToHeadingSlug={editorScrollTarget}
									value={commandTaskfileInSection(formState.body)}
									searchQuery={searchQuery}
									searchIndex={searchIndex}
								/>
							) : (
								<RichTextEditor
									ariaLabel="Context document editor"
									documentPath={selectedDocument.path}
									inlineReferences={selectedDocument.inlineReferences}
									blocks={formState.blocks}
									onChange={(value, blocks) => {
									if (value !== formState.body) {
										actions.updateFormField("body", value);
									} else if (isDocumentBodyChangeMeaningful(formState.body, value)) {
										actions.updateFormField("body", value);
									}
									actions.updateBlocks(blocks);
									}}
									onReferenceOpen={(documentId, graphPath) => actions.openInlineReference(documentId, graphPath)}
									onDateOpen={actions.openDate}
									onAssetOpenInThread={(assetHref, assetName, kind) => {
										actions.openThreadAsset(assetHref, assetName, kind);
									}}
									referenceLookupGraph={selectedDocument.graph}
									ref={rightRailDocumentEditorRef}
									onScrollCompleted={actions.clearEditorScrollTarget}
									placeholder="Type / for headings, lists, quotes, links, and highlights"
									scrollToHeadingSlug={editorScrollTarget}
									value={formState.body}
									searchQuery={searchQuery}
									searchIndex={searchIndex}
								/>
							)}
						</div>

						{selectedDocument.type === "command" && (
							<CommandTasksPanel documentId={selectedDocument.id} body={formState.body} initialRunId={commandRunId} beforeRun={actions.flushPendingSaves} />
						)}

						{(selectedDocument.tags ?? []).length > 0 && (
							<div className="chip-list">
								{(selectedDocument.tags ?? []).map((tag) => (
									<Badge key={tag} variant="secondary">
										{tag}
									</Badge>
								))}
							</div>
						)}

						{outgoingLinks.length > 0 && (
							<section className="detail-section">
								<h4>Outgoing Links</h4>
								<div className="link-list">
									{outgoingLinks.map((link) => (
										<Button
											key={`${link.nodeId}:${link.context}`}
											variant="outline"
											size="sm"
											onClick={() => actions.inspectDocument(link.nodeId, link.graphPath)}
											className="rounded-full h-7 px-3 text-xs"
											type="button"
										>
											{link.nodeId}{link.context ? ` — ${link.context}` : ""}
										</Button>
									))}
								</div>
							</section>
						)}

						{incomingLinks.length > 0 && (
							<section className="detail-section">
								<h4>Incoming Links</h4>
								<div className="link-list">
									{incomingLinks.map((link) => (
										<Button
											key={`${link.nodeId}:${link.context}`}
											variant="outline"
											size="sm"
											onClick={() => actions.inspectDocument(link.nodeId, link.graphPath)}
											className="rounded-full h-7 px-3 text-xs"
											type="button"
										>
											{link.nodeId}{link.context ? ` — ${link.context}` : ""}
										</Button>
									))}
								</div>
							</section>
						)}

					</div>

				</div>
			)}
		</div>
	);
}

export const DocumentEditorPane = memo(DocumentEditorPaneComponent);
