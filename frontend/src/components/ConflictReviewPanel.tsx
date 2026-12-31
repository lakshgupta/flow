import { Button } from "./ui/button";
import { buildDocumentConflictDiff, buildHomeConflictDiff, type ConflictDiff } from "../lib/conflictDiff";
import type { PendingConflict } from "../types";

export type ConflictReviewPanelProps = {
  conflicts: PendingConflict[];
  busyIds?: Record<string, boolean>;
  onKeepLocal: (conflict: PendingConflict) => void;
  onUseExternal: (conflict: PendingConflict) => void;
};

function conflictDiff(conflict: PendingConflict): ConflictDiff | null {
  if (conflict.serverDocument === undefined) {
    return null;
  }
  if (conflict.kind === "home") {
    return buildHomeConflictDiff(conflict.localState, conflict.serverDocument);
  }
  return buildDocumentConflictDiff(conflict.localState, conflict.serverDocument);
}

function fieldValue(value: string): string {
  return value === "" ? "(empty)" : value;
}

export function ConflictReviewPanel({
  conflicts,
  busyIds = {},
  onKeepLocal,
  onUseExternal,
}: ConflictReviewPanelProps) {
  if (conflicts.length === 0) {
    return null;
  }

  return (
    <div className="conflict-review-stack" role="region" aria-label="Conflict review">
      {conflicts.map((conflict) => {
        const diff = conflictDiff(conflict);
        const busy = busyIds[conflict.documentId] === true;
        const bodyChanged = diff?.bodyChanged === true || conflict.localState.body !== (conflict.serverDocument?.body ?? conflict.localState.body);
        return (
          <section
            key={conflict.documentId}
            className="conflict-review-panel"
            aria-label={`Conflict review for ${conflict.title}`}
          >
            <header className="conflict-review-header">
              <div>
                <h2 className="conflict-review-title">Review conflict: {conflict.title}</h2>
                <p className="conflict-review-description">
                  Another writer changed this {conflict.kind === "home" ? "home document" : "document"}.
                  Autosave is paused until you choose a version.
                </p>
              </div>
              <span className="conflict-review-revision">External revision {conflict.externalRevision}</span>
            </header>

            {diff === null ? (
              <p className="conflict-review-empty">The external copy is not loaded yet. Keep your draft or try the external version again.</p>
            ) : (
              <>
                {diff.fields.length > 0 ? (
                  <div className="conflict-review-fields">
                    {diff.fields.map((field) => (
                      <div key={field.label} className="conflict-review-field">
                        <span className="conflict-review-field-label">{field.label}</span>
                        <div className="conflict-review-field-values">
                          <div>
                            <span className="conflict-review-value-label">Local</span>
                            <pre className="conflict-review-value conflict-review-local">{fieldValue(field.local)}</pre>
                          </div>
                          <div>
                            <span className="conflict-review-value-label">External</span>
                            <pre className="conflict-review-value conflict-review-external">{fieldValue(field.external)}</pre>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {bodyChanged ? (
                  <div className="conflict-review-body">
                    <h3 className="conflict-review-section-title">Body changes</h3>
                    <div className="conflict-review-diff" role="group" aria-label="Body diff">
                      {diff.bodyLines.map((line, index) => (
                        <div
                          key={`${index}-${line.kind}`}
                          className={`conflict-review-diff-line conflict-review-diff-${line.kind}`}
                          data-diff-kind={line.kind}
                        >
                          <span className="conflict-review-diff-marker" aria-hidden="true">
                            {line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " "}
                          </span>
                          <code>{line.text === "" ? " " : line.text}</code>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {diff.fields.length === 0 && !bodyChanged ? (
                  <p className="conflict-review-empty">The local draft and external version now match in content.</p>
                ) : null}
              </>
            )}

            <div className="conflict-review-actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => onUseExternal(conflict)}>
                Use external version
              </Button>
              <Button type="button" disabled={busy} onClick={() => onKeepLocal(conflict)}>
                Keep my version
              </Button>
            </div>
          </section>
        );
      })}
    </div>
  );
}
