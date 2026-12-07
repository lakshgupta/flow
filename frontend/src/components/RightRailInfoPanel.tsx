import { ArrowDownLeft, ArrowUpRight, Info } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { formatDocumentType } from "../lib/docUtils";
import { loadBacklinks } from "../lib/api";
import type { DocumentLinkDetail } from "./DocumentEditorPane";
import type { Backlink, DocumentResponse, GraphTreeResponse } from "../types";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader } from "./ui/card";

type RightRailInfoPanelProps = {
  document: DocumentResponse | null;
  graphTree: GraphTreeResponse | null;
  links: { outgoing: DocumentLinkDetail[]; incoming: DocumentLinkDetail[] };
  onInspectDocument: (documentId: string, graphPath: string) => void;
  onOpenGraph: (graphPath: string) => void;
};

type BacklinkRow = {
  id: string;
  type: string;
  graph: string;
  title: string;
  path: string;
  context: string;
};

function formatTimestamp(value?: string): string {
  if (value === undefined || value.trim() === "") return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function wordCount(body: string): number {
  const trimmed = body.trim();
  if (trimmed === "") return 0;
  return trimmed.split(/\s+/).length;
}

function linkDetails(context: string): string {
  return context.trim() === "" ? "No context" : context;
}

export function RightRailInfoPanel({
  document,
  graphTree,
  links,
  onInspectDocument,
  onOpenGraph,
}: RightRailInfoPanelProps) {
  const documentId = document?.id ?? "";
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [backlinksLoading, setBacklinksLoading] = useState(false);
  const [backlinksError, setBacklinksError] = useState("");

  useEffect(() => {
    if (documentId === "") {
      setBacklinks([]);
      setBacklinksLoading(false);
      setBacklinksError("");
      return;
    }

    let cancelled = false;
    setBacklinksLoading(true);
    setBacklinksError("");
    void loadBacklinks(documentId)
      .then((items) => {
        if (cancelled) return;
        setBacklinks(items);
        setBacklinksLoading(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setBacklinks([]);
        setBacklinksError(error instanceof Error ? error.message : "Could not load backlinks.");
        setBacklinksLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [documentId]);

  const filesById = useMemo(() => {
    const next = new Map<string, { title: string; type: string; graph: string; path: string }>();
    for (const graph of graphTree?.graphs ?? []) {
      for (const file of graph.files) {
        next.set(file.id, {
          title: file.title,
          type: file.type,
          graph: graph.graphPath,
          path: file.path,
        });
      }
    }
    return next;
  }, [graphTree]);

  const backlinkRows = useMemo(() => {
    const merged = new Map<string, BacklinkRow>();

    for (const backlink of backlinks) {
      merged.set(backlink.id, {
        id: backlink.id,
        type: backlink.type,
        graph: backlink.graph,
        title: backlink.title,
        path: backlink.path,
        context: "",
      });
    }

    // Declared note-to-note links are directional in the document response but
    // stored as note_links in the index, so merge them here with any inline
    // mention the backlinks endpoint already returned.
    for (const link of links.incoming) {
      const known = merged.get(link.nodeId);
      const file = filesById.get(link.nodeId);
      merged.set(link.nodeId, {
        id: link.nodeId,
        type: known?.type ?? file?.type ?? "",
        graph: known?.graph ?? link.graphPath ?? file?.graph ?? "",
        title: known?.title ?? file?.title ?? link.nodeId,
        path: known?.path ?? file?.path ?? "",
        context: link.context,
      });
    }

    return Array.from(merged.values()).sort((left, right) => left.title.localeCompare(right.title));
  }, [backlinks, filesById, links.incoming]);

  return (
    <Card className="detail-card-context shell-context-card info-panel">
      <CardHeader className="panel-header shell-context-header">
        <div>
          <h3>Info</h3>
          <p className="info-panel-subtitle">
            {document === null
              ? "Open a document to see its context."
              : `${formatDocumentType(document.type)} · ${document.graph}`}
          </p>
        </div>
      </CardHeader>
      <CardContent className="shell-context-content info-panel-content">
        {document === null ? (
          <div className="info-panel-empty">
            <Info size={20} aria-hidden="true" />
            <p>Select a document to see its details, links, and backlinks.</p>
          </div>
        ) : (
          <>
            <section className="info-section" aria-label="Document details">
              <h4>Details</h4>
              <dl className="info-grid">
                <div>
                  <dt>Type</dt>
                  <dd>{formatDocumentType(document.type)}</dd>
                </div>
                <div>
                  <dt>Graph</dt>
                  <dd>
                    <button
                      type="button"
                      className="info-graph-button"
                      onClick={() => onOpenGraph(document.graph)}
                    >
                      {document.graph}
                    </button>
                  </dd>
                </div>
                {document.status !== undefined && document.status !== "" ? (
                  <div>
                    <dt>Status</dt>
                    <dd>{document.status}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Words</dt>
                  <dd>{wordCount(document.body).toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{formatTimestamp(document.createdAt)}</dd>
                </div>
                <div>
                  <dt>Updated</dt>
                  <dd>{formatTimestamp(document.updatedAt)}</dd>
                </div>
              </dl>
              {document.description.trim() !== "" ? (
                <p className="info-description">{document.description}</p>
              ) : null}
              {(document.tags ?? []).length > 0 ? (
                <div className="chip-list info-tags">
                  {(document.tags ?? []).map((tag) => (
                    <Badge key={tag} variant="secondary">
                      {tag}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </section>

            <section className="info-section" aria-label="Outgoing links">
              <h4>
                <ArrowUpRight size={14} aria-hidden="true" />
                Links
              </h4>
              {links.outgoing.length === 0 ? (
                <p className="info-empty">No outgoing links.</p>
              ) : (
                <div className="info-link-list">
                  {links.outgoing.map((link) => (
                    <button
                      key={`${link.nodeId}:${link.context}`}
                      type="button"
                      className="info-link-row"
                      onClick={() => onInspectDocument(link.nodeId, link.graphPath)}
                    >
                      <strong>{filesById.get(link.nodeId)?.title ?? link.nodeId}</strong>
                      <span>{linkDetails(link.context)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="info-section" aria-label="Inline mentions">
              <h4>
                <ArrowUpRight size={14} aria-hidden="true" />
                Mentions in this note
              </h4>
              {(document.inlineReferences ?? []).length === 0 ? (
                <p className="info-empty">No inline mentions.</p>
              ) : (
                <div className="info-link-list">
                  {(document.inlineReferences ?? []).map((reference) => (
                    <button
                      key={reference.token}
                      type="button"
                      className="info-link-row"
                      onClick={() => onInspectDocument(reference.targetId, reference.targetGraph)}
                    >
                      <strong>{reference.targetTitle || reference.targetId}</strong>
                      <span>{reference.targetGraph || "No graph"}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className="info-section" aria-label="Backlinks">
              <h4>
                <ArrowDownLeft size={14} aria-hidden="true" />
                Backlinks
              </h4>
              {backlinksLoading ? (
                <p className="info-empty">Loading backlinks…</p>
              ) : backlinksError !== "" ? (
                <p className="status-line status-line-error" role="alert">
                  {backlinksError}
                </p>
              ) : backlinkRows.length === 0 ? (
                <p className="info-empty">No backlinks yet.</p>
              ) : (
                <div className="info-link-list">
                  {backlinkRows.map((backlink) => (
                    <button
                      key={backlink.id}
                      type="button"
                      className="info-link-row"
                      onClick={() => onInspectDocument(backlink.id, backlink.graph)}
                    >
                      <strong>{backlink.title}</strong>
                      <span>
                        {backlink.type !== "" ? formatDocumentType(backlink.type) : "Reference"}
                        {backlink.graph !== "" ? ` · ${backlink.graph}` : ""}
                      </span>
                      {backlink.context !== "" ? <em>{backlink.context}</em> : null}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </CardContent>
    </Card>
  );
}
