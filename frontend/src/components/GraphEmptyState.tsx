import { memo, type DragEvent as ReactDragEvent } from "react";

import type { GraphCreateType } from "../types";

type GraphEmptyStateActions = {
  setDragActive: (active: boolean) => void;
  handleFilesDrop: (files: FileList | File[]) => void;
  handleFilesDropFromURIs: (dataTransfer: DataTransfer, graphPath: string) => void;
  createGraphDocument: (type: GraphCreateType) => void;
};

export type GraphEmptyStateProps = {
  selectedGraphPath: string;
  graphCanvasDragActive: boolean;
  graphCreateError: string;
  graphCreatePendingType: GraphCreateType | "";
  actions: GraphEmptyStateActions;
};

function updateDragState(event: ReactDragEvent<HTMLElement>, selectedGraphPath: string, setDragActive: (active: boolean) => void): void {
  event.preventDefault();
  if (selectedGraphPath !== "") {
    setDragActive(true);
  }
}

function GraphEmptyStateComponent({
  selectedGraphPath,
  graphCanvasDragActive,
  graphCreateError,
  graphCreatePendingType,
  actions,
}: GraphEmptyStateProps) {
  return (
    <section
      className={`graph-empty-state shell-inner-card${graphCanvasDragActive ? " graph-canvas-shell-dragover" : ""}`}
      onDragEnter={(event) => updateDragState(event, selectedGraphPath, actions.setDragActive)}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        if (selectedGraphPath !== "") {
          actions.setDragActive(true);
        }
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        const related = event.relatedTarget;
        if (related instanceof HTMLElement && event.currentTarget.contains(related)) {
          return;
        }
        actions.setDragActive(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        actions.setDragActive(false);
        if (selectedGraphPath === "") {
          return;
        }
        // In Wails desktop mode, always use the URI-based path because the
        // HTTP multipart upload does not work through the Wails asset server.
        actions.handleFilesDropFromURIs(event.dataTransfer, selectedGraphPath);
      }}
    >
      <div className="graph-empty-state-copy">
        <p className="section-kicker">Empty graph</p>
        <h3>Start this canvas</h3>
        <p>
          Add the first document to <strong>{selectedGraphPath}</strong>. It opens in the right pane straight away.
        </p>
      </div>

      {graphCreateError !== "" ? <p className="status-line status-line-error">{graphCreateError}</p> : null}

      <div className="graph-create-grid">
        <button
          className="graph-create-action graph-create-action-note"
          onClick={() => actions.createGraphDocument("note")}
          disabled={graphCreatePendingType !== ""}
          type="button"
        >
          <span className="graph-create-action-type">Note</span>
          <strong>Capture context</strong>
          <span>Design details, links, and working notes.</span>
        </button>
        <button
          className="graph-create-action graph-create-action-task"
          onClick={() => actions.createGraphDocument("task")}
          disabled={graphCreatePendingType !== ""}
          type="button"
        >
          <span className="graph-create-action-type">Task</span>
          <strong>Define work</strong>
          <span>A dependency-ready task with status, links, and a body.</span>
        </button>
        <button
          className="graph-create-action graph-create-action-command"
          onClick={() => actions.createGraphDocument("command")}
          disabled={graphCreatePendingType !== ""}
          type="button"
        >
          <span className="graph-create-action-type">Command</span>
          <strong>Store a command</strong>
          <span>A runnable shell step, saved as a document.</span>
        </button>
      </div>

      {graphCreatePendingType !== "" ? <p className="empty-state-inline">Creating {graphCreatePendingType}…</p> : null}
    </section>
  );
}

export const GraphEmptyState = memo(GraphEmptyStateComponent);