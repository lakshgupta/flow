import { CheckSquare, FileText, Paintbrush, Printer, Terminal, Trash2, Wand2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { GraphCanvasOverlayController } from "./graphCanvasOverlayController";
import { GRAPH_DIRECTORY_COLOR_OPTIONS } from "../lib/graphColors";
import { edgeTypeFixLabel, graphCanvasEdgeViolations } from "../lib/graphCanvasUtils";

function normalizeRelationshipTag(value: string): string {
  return value.trim();
}

function appendRelationshipTag(tags: string[], rawValue: string): string[] {
  const nextTag = normalizeRelationshipTag(rawValue);
  if (nextTag === "") {
    return tags;
  }

  if (tags.some((tag) => tag.toLowerCase() === nextTag.toLowerCase())) {
    return tags;
  }

  return [...tags, nextTag];
}

export interface GraphCanvasOverlayInteractionProps {
  controller: GraphCanvasOverlayController;
}

export function GraphCanvasOverlayInteraction({
  controller,
}: GraphCanvasOverlayInteractionProps) {
  const {
    canvasContextMenu,
    nodeContextMenu,
    connectingFrom,
    connectingPointerPos,
    connectingStartPos,
    connectingTarget,
    edgeToolbar,
    relationshipTagCatalog,
    edgeViolations,
  } = controller.state;
  const { closeCanvasContextMenu, createGraphDocument, setEdgeToolbarState, persistEdgeToolbar, quickFixEdge, fixAllEdgeViolations, closeNodeContextMenu, setNodeColor, deleteNode, exportNodePdf } = controller.actions;
  const [relationshipTagInput, setRelationshipTagInput] = useState<string>("");

  const toolbarEdgeViolations = edgeToolbar === null
    ? []
    : graphCanvasEdgeViolations(
        { source: edgeToolbar.sourceId, target: edgeToolbar.targetId, relationships: edgeToolbar.relationships },
        controller.state.edgeViolations,
      );

  useEffect(() => {
    setRelationshipTagInput("");
  }, [edgeToolbar?.edgeId]);

  return (
    <>
      {canvasContextMenu && (
        <div
          className="canvas-context-menu"
          style={{ left: canvasContextMenu.x, top: canvasContextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className="flow-dropdown-item"
            onClick={() => {
              closeCanvasContextMenu();
              createGraphDocument("note");
            }}
          >
            <FileText size={13} /> Add note
          </button>
          <button
            type="button"
            className="flow-dropdown-item"
            onClick={() => {
              closeCanvasContextMenu();
              createGraphDocument("task");
            }}
          >
            <CheckSquare size={13} /> Add task
          </button>
          <button
            type="button"
            className="flow-dropdown-item"
            onClick={() => {
              closeCanvasContextMenu();
              createGraphDocument("command");
            }}
          >
            <Terminal size={13} /> Add command
          </button>
          {edgeViolations.length > 0 && (
            <>
              <div className="canvas-context-menu-separator" />
              <button
                type="button"
                className="flow-dropdown-item"
                title="Apply every quick fix — Alt+Shift+F"
                onClick={() => {
                  closeCanvasContextMenu();
                  void fixAllEdgeViolations();
                }}
              >
                <Wand2 size={13} /> Fix all violations ({edgeViolations.length})
              </button>
            </>
          )}
        </div>
      )}

      {nodeContextMenu && (
        <div
          className="canvas-context-menu canvas-node-context-menu"
          style={{ left: nodeContextMenu.x, top: nodeContextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="canvas-context-menu-header">
            <span><Paintbrush size={12} /> Node color</span>
            <button
              type="button"
              className="canvas-node-context-menu-close"
              onClick={closeNodeContextMenu}
              aria-label="Close color picker"
            >
              <X size={12} />
            </button>
          </div>
          <button
            type="button"
            className="flow-dropdown-item"
            onClick={() => setNodeColor(nodeContextMenu.nodeId, null)}
          >
            <span className="graph-color-swatch graph-color-swatch-none" aria-hidden="true" />
            Use graph color
          </button>
          {GRAPH_DIRECTORY_COLOR_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className="flow-dropdown-item"
              onClick={() => setNodeColor(nodeContextMenu.nodeId, option.id)}
            >
              <span className="graph-color-swatch" style={{ backgroundColor: option.hex }} aria-hidden="true" />
              {option.label}
            </button>
          ))}
          <div className="canvas-context-menu-separator" />
          <button
            type="button"
            className="flow-dropdown-item"
            onClick={() => exportNodePdf(nodeContextMenu.nodeId)}
          >
            <Printer size={13} /> Export as PDF
          </button>
          <div className="canvas-context-menu-separator" />
          <button
            type="button"
            className="flow-dropdown-item"
            data-variant="destructive"
            onClick={() => deleteNode(nodeContextMenu.nodeId)}
          >
            <Trash2 size={13} /> Delete
          </button>
        </div>
      )}

      {edgeToolbar !== null && (
        <div
          className="graph-edge-toolbar"
          style={{
            left: edgeToolbar.x,
            top: edgeToolbar.y,
            transform: "translate(-50%, calc(-100% - 12px))",
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          data-edge-toolbar="true"
        >
          <div className="graph-edge-toolbar-meta" aria-label="Edge direction">
            {edgeToolbar.sourceId} -&gt; {edgeToolbar.targetId}
          </div>

          <label className="graph-edge-toolbar-field">
            <span>Relationship tags</span>
            <div className="graph-edge-tag-editor">
              {edgeToolbar.relationships.length === 0 ? (
                <span className="graph-edge-tag-empty">No tags</span>
              ) : (
                <div className="graph-edge-tag-list" aria-label="Relationship tags">
                  {edgeToolbar.relationships.map((tag) => (
                    <span key={tag} className="graph-edge-tag-chip">
                      {tag}
                      <button
                        type="button"
                        className="graph-edge-tag-remove"
                        onClick={() => setEdgeToolbarState({
                          ...edgeToolbar,
                          relationships: edgeToolbar.relationships.filter((candidate) => candidate !== tag),
                        })}
                        aria-label={`Remove relationship tag ${tag}`}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="graph-edge-tag-input-row">
                <input
                  type="text"
                  value={relationshipTagInput}
                  onChange={(event) => setRelationshipTagInput(event.target.value)}
                  placeholder="Add relationship tag"
                  aria-label="Add relationship tag"
                  list="relationship-tag-catalog"
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== ",") {
                      return;
                    }

                    event.preventDefault();
                    const nextTags = appendRelationshipTag(edgeToolbar.relationships, relationshipTagInput);
                    setEdgeToolbarState({ ...edgeToolbar, relationships: nextTags });
                    setRelationshipTagInput("");
                  }}
                />
                <button
                  type="button"
                  className="flow-dropdown-item"
                  onClick={() => {
                    const nextTags = appendRelationshipTag(edgeToolbar.relationships, relationshipTagInput);
                    setEdgeToolbarState({ ...edgeToolbar, relationships: nextTags });
                    setRelationshipTagInput("");
                  }}
                >
                  Add
                </button>
              </div>

              {relationshipTagCatalog.length > 0 && (
                <datalist id="relationship-tag-catalog">
                  {relationshipTagCatalog.map((tag) => (
                    <option key={tag} value={tag} />
                  ))}
                </datalist>
              )}
            </div>
          </label>

          <label className="graph-edge-toolbar-field">
            <span>Context</span>
            <input
              type="text"
              value={edgeToolbar.context}
              onChange={(event) => setEdgeToolbarState({ ...edgeToolbar, context: event.target.value })}
              placeholder="Describe this link"
              aria-label="Edge context"
              onKeyDown={(event) => {
                if (event.key !== "Enter") {
                  return;
                }
                event.preventDefault();
                void persistEdgeToolbar(edgeToolbar);
              }}
            />
          </label>

          {toolbarEdgeViolations.length > 0 && (
            <div className="graph-edge-toolbar-fixes">
              <div className="graph-edge-toolbar-fixes-title">
                <Wand2 size={11} /> Quick fix
              </div>
              {toolbarEdgeViolations.map((violation, index) => {
                const fixLabel = edgeTypeFixLabel(violation);
                return (
                  <div
                    key={`${violation.relationship}:${index}`}
                    className="graph-edge-toolbar-fix"
                    data-severity={violation.severity}
                  >
                    <span className="graph-edge-toolbar-fix-message">{violation.message}</span>
                    <button
                      type="button"
                      className="flow-dropdown-item graph-edge-toolbar-fix-apply"
                      onClick={() => {
                        void quickFixEdge(
                          {
                            sourceId: edgeToolbar.sourceId,
                            targetId: edgeToolbar.targetId,
                            context: edgeToolbar.context,
                            relationships: edgeToolbar.relationships,
                          },
                          violation,
                        );
                      }}
                    >
                      {fixLabel === "" ? "Remove tag" : `Replace with ${fixLabel}`}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="graph-edge-toolbar-actions">
            <button
              type="button"
              className="flow-dropdown-item"
              onClick={() => {
                void persistEdgeToolbar(edgeToolbar);
              }}
            >
              Save
            </button>
            <button
              type="button"
              className="flow-dropdown-item"
              onClick={() => setEdgeToolbarState(null)}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {connectingFrom !== null && connectingPointerPos !== null && connectingStartPos !== null && (
        <svg
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", zIndex: 9998 }}
        >
          <line
            x1={connectingStartPos.x}
            y1={connectingStartPos.y}
            x2={connectingPointerPos.x}
            y2={connectingPointerPos.y}
            stroke="var(--graph-edge)"
            strokeWidth={2.5}
            strokeDasharray="6 4"
          />
          <circle
            cx={connectingPointerPos.x}
            cy={connectingPointerPos.y}
            r={5}
            fill={connectingTarget !== null ? "var(--graph-edge)" : "var(--graph-edge-hover)"}
          />
        </svg>
      )}
    </>
  );
}