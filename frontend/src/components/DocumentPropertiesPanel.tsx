import { ArrowDownLeft, ArrowUpRight, ChevronRight, Paintbrush, Plus, X } from "lucide-react";
import { useState } from "react";

import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { GRAPH_DIRECTORY_COLOR_OPTIONS } from "../lib/graphColors";
import { TASK_STATUS_OPTIONS } from "../lib/graphCanvasLeaf";

import type { DocumentFormState, DocumentResponse } from "../types";

type DocumentLinkStat = {
  nodeId: string;
  context: string;
  linkType: string;
  graphPath?: string;
};

type EditableLinkDetail = {
  nodeId: string;
  context: string;
  linkType: string;
  graphPath?: string;
};

function formatLinkCount(count: number, direction: "incoming" | "outgoing"): string {
  return `${count} ${direction} ${count === 1 ? "link" : "links"}`;
}

function summarizeLinks(links: DocumentLinkStat[]): string {
  if (links.length === 0) {
    return "None";
  }

  return links.map((link) => {
    const details = [link.linkType, link.context].filter((value) => value.trim() !== "").join(" · ");
    return details === "" ? link.nodeId : `${link.nodeId} (${details})`;
  }).join(", ");
}

function describeIncomingLink(link: DocumentLinkStat): string {
  return [link.linkType.trim(), link.context.trim()].filter((value) => value !== "").join(" · ");
}

export interface DocumentPropertiesPanelProps {
  selectedDocument: DocumentResponse;
  formState: DocumentFormState;
  linkStats: {
		outgoing: DocumentLinkStat[];
		incoming: DocumentLinkStat[];
  };
  editableOutgoingLinks: EditableLinkDetail[];
  availableLinkTargets: string[];
  onAddOutgoingLink: (nodeId: string) => void;
  onRemoveOutgoingLink: (nodeId: string) => void;
  onUpdateLinkDetail: (nodeId: string, field: "linkType" | "context", value: string) => void;
  /** Open a linked document (either direction) as a thread panel. */
  onOpenLink: (nodeId: string, graphPath: string) => void;
  updateFormField: (field: keyof DocumentFormState, value: string) => void;
}

export function DocumentPropertiesPanel({
  selectedDocument,
  formState,
  linkStats,
  editableOutgoingLinks,
  availableLinkTargets,
  onAddOutgoingLink,
  onRemoveOutgoingLink,
  onUpdateLinkDetail,
  onOpenLink,
  updateFormField,
}: DocumentPropertiesPanelProps) {
  const [newLinkTarget, setNewLinkTarget] = useState<string>("");
  const isTypedDocument = selectedDocument.type === "task" || selectedDocument.type === "command";

  function handleAddOutgoingLink(): void {
    const nextTarget = newLinkTarget.trim();
    if (nextTarget === "") {
      return;
    }

    onAddOutgoingLink(nextTarget);
    setNewLinkTarget("");
  }

  return (
    <div className="center-document-properties">
      <section className="center-document-properties-section" aria-label="Document details">
        <label className="center-document-properties-field editor-field">
          <span>Description</span>
          <textarea
            aria-label="Document description"
            placeholder="Add a brief description…"
            rows={3}
            value={formState.description}
            onChange={(event) => updateFormField("description", event.target.value)}
          />
        </label>
        <label className="center-document-properties-field editor-field">
          <span>Tags</span>
          <textarea
            aria-label="Document tags"
            placeholder="Add tags, one per line or comma separated"
            rows={2}
            value={formState.tags}
            onChange={(event) => updateFormField("tags", event.target.value)}
          />
        </label>
        <section className="center-document-properties-field editor-field" aria-label="Node color override">
          <span><Paintbrush size={12} aria-hidden="true" /> Node color</span>
          <div className="document-node-color-swatches">
            <button
              type="button"
              title="Use graph color (no override)"
              aria-label="Use graph color"
              aria-pressed={formState.color === ""}
              className={`document-node-color-swatch document-node-color-swatch-none ${formState.color === "" ? "document-node-color-swatch-active" : ""}`}
              onClick={() => updateFormField("color", "")}
            />
            {GRAPH_DIRECTORY_COLOR_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                title={option.label}
                aria-label={option.label}
                aria-pressed={formState.color === option.id}
                className={`document-node-color-swatch ${formState.color === option.id ? "document-node-color-swatch-active" : ""}`}
                style={{ backgroundColor: option.hex }}
                onClick={() => updateFormField("color", option.id)}
              />
            ))}
          </div>
        </section>
      </section>

      {isTypedDocument && (
        <section className="center-document-properties-section" aria-label="Document type fields">
          <h5 className="center-document-properties-section-heading">
            <span className="center-document-properties-heading-label">
              {selectedDocument.type === "task" ? "Task" : "Command"}
            </span>
          </h5>

          {selectedDocument.type === "task" ? (
            <>
              <label className="center-document-properties-field editor-field">
                <span>Status</span>
                <select
                  aria-label="Task status"
                  value={formState.status}
                  onChange={(event) => updateFormField("status", event.target.value)}
                >
                  <option value="">No status</option>
                  {TASK_STATUS_OPTIONS.map((status) => (
                    <option key={status} value={status}>{status}</option>
                  ))}
                  {formState.status.trim() !== "" && !TASK_STATUS_OPTIONS.includes(formState.status as (typeof TASK_STATUS_OPTIONS)[number]) ? (
                    <option value={formState.status}>{formState.status}</option>
                  ) : null}
                </select>
              </label>
              <div className="center-document-properties-dates">
                <label className="center-document-properties-field editor-field">
                  <span>Start</span>
                  <Input
                    type="date"
                    aria-label="Task start date"
                    value={formState.start}
                    onChange={(event) => updateFormField("start", event.target.value)}
                  />
                </label>
                <label className="center-document-properties-field editor-field">
                  <span>Due</span>
                  <Input
                    type="date"
                    aria-label="Task due date"
                    value={formState.due}
                    onChange={(event) => updateFormField("due", event.target.value)}
                  />
                </label>
              </div>
            </>
          ) : null}

          {selectedDocument.type === "command" ? (
            <>
              <label className="center-document-properties-field editor-field">
                <span>Name</span>
                <Input
                  aria-label="Command name"
                  placeholder="Command name"
                  value={formState.name}
                  onChange={(event) => updateFormField("name", event.target.value)}
                />
              </label>
              <label className="center-document-properties-field editor-field">
                <span>Env</span>
                <textarea
                  aria-label="Command environment variables"
                  placeholder="KEY=value, one per line"
                  rows={3}
                  value={formState.env}
                  onChange={(event) => updateFormField("env", event.target.value)}
                />
              </label>
              <label className="center-document-properties-field editor-field">
                <span>Run</span>
                <textarea
                  aria-label="Command run script"
                  placeholder="Shell command/script body"
                  rows={3}
                  value={formState.run}
                  onChange={(event) => updateFormField("run", event.target.value)}
                />
              </label>
            </>
          ) : null}
        </section>
      )}

      <section className="center-document-properties-section" aria-label="Outgoing links">
        <h5 className="center-document-properties-section-heading">
          <span className="center-document-properties-heading-label">
            <ArrowUpRight size={13} aria-hidden="true" />
            Outgoing links
          </span>
          <span
            className="center-document-properties-heading-count"
            title={`${formatLinkCount(linkStats.outgoing.length, "outgoing")}: ${summarizeLinks(linkStats.outgoing)}`}
          >
            {linkStats.outgoing.length}
          </span>
        </h5>
        <div className="center-document-properties-link-add-row">
          <Input
            aria-label="Add outgoing link target"
            placeholder="Link to a document…"
            value={newLinkTarget}
            onChange={(event) => setNewLinkTarget(event.target.value)}
            list="document-link-target-options"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Add outgoing link"
            title="Add outgoing link"
            onClick={handleAddOutgoingLink}
          >
            <Plus size={15} aria-hidden="true" />
          </Button>
          <datalist id="document-link-target-options">
            {availableLinkTargets.map((target) => (
              <option key={target} value={target} />
            ))}
          </datalist>
        </div>
        {editableOutgoingLinks.length === 0 ? (
          <p className="center-document-properties-links-empty">No outgoing links yet.</p>
        ) : (
          <div className="center-document-properties-link-list">
            {editableOutgoingLinks.map((link) => (
              <div key={link.nodeId} className="center-document-properties-link-row">
                <div className="center-document-properties-link-row-header">
                  <span className="center-document-properties-link-direction" aria-hidden="true">
                    <ArrowUpRight size={12} />
                  </span>
                  <button
                    type="button"
                    className="center-document-properties-link-node center-document-properties-link-open"
                    title={`Open ${link.nodeId}`}
                    aria-label={`Open linked document ${link.nodeId}`}
                    onClick={() => onOpenLink(link.nodeId, link.graphPath ?? "")}
                  >
                    {link.nodeId}
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="center-document-properties-link-remove"
                    aria-label={`Remove link to ${link.nodeId}`}
                    title={`Remove link to ${link.nodeId}`}
                    onClick={() => onRemoveOutgoingLink(link.nodeId)}
                  >
                    <X size={13} aria-hidden="true" />
                  </Button>
                </div>
                <div className="center-document-properties-link-fields">
                  <label className="center-document-properties-link-field">
                    <span>Relation</span>
                    <Input
                      aria-label={`Link type for ${link.nodeId}`}
                      placeholder="depends-on"
                      value={link.linkType}
                      onChange={(event) => onUpdateLinkDetail(link.nodeId, "linkType", event.target.value)}
                    />
                  </label>
                  <label className="center-document-properties-link-field">
                    <span>Context</span>
                    <Input
                      aria-label={`Link context for ${link.nodeId}`}
                      placeholder="Optional"
                      value={link.context}
                      onChange={(event) => onUpdateLinkDetail(link.nodeId, "context", event.target.value)}
                    />
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="center-document-properties-section" aria-label="Incoming links">
        <h5 className="center-document-properties-section-heading">
          <span className="center-document-properties-heading-label">
            <ArrowDownLeft size={13} aria-hidden="true" />
            Backlinks
          </span>
          <span
            className="center-document-properties-heading-count"
            title={`${formatLinkCount(linkStats.incoming.length, "incoming")}: ${summarizeLinks(linkStats.incoming)}`}
          >
            {linkStats.incoming.length}
          </span>
        </h5>
        {linkStats.incoming.length === 0 ? (
          <p className="center-document-properties-links-empty">No backlinks yet.</p>
        ) : (
          <div className="center-document-properties-link-list">
            {linkStats.incoming.map((link) => {
              const meta = describeIncomingLink(link);
              return (
                <div key={link.nodeId} className="center-document-properties-link-row center-document-properties-backlink-row">
                  <button
                    type="button"
                    className="center-document-properties-backlink-button"
                    title={`Open ${link.nodeId}`}
                    aria-label={`Open linking document ${link.nodeId}`}
                    onClick={() => onOpenLink(link.nodeId, link.graphPath ?? "")}
                  >
                    <span className="center-document-properties-link-direction" aria-hidden="true">
                      <ArrowDownLeft size={12} />
                    </span>
                    <span className="center-document-properties-backlink-text">
                      <span className="center-document-properties-link-node">{link.nodeId}</span>
                      {meta !== "" ? <span className="center-document-properties-link-meta">{meta}</span> : null}
                    </span>
                    <ChevronRight className="center-document-properties-link-chevron" size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
