import { CheckSquare, FileText, Maximize2, Paintbrush, PanelRight, Play, Printer, Terminal, Trash2, Unlink, Wand2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GraphCanvasOverlayController } from "./graphCanvasOverlayController";
import { loadCommandTasks, type CommandTaskInfo } from "../lib/api";
import { GRAPH_DIRECTORY_COLOR_OPTIONS } from "../lib/graphColors";
import { edgeTypeFixLabel, graphCanvasEdgeViolations } from "../lib/graphCanvasUtils";

function parseEdgeMenuDirection(edgeId: string): { sourceId: string; targetId: string } | null {
  const parts = edgeId.split(":");
  if (parts.length < 3 || parts[0] !== "link") {
    return null;
  }
  return { sourceId: parts[1], targetId: parts.slice(2).join(":") };
}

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
    edgeContextMenu,
    connectingFrom,
    connectingPointerPos,
    connectingStartPos,
    connectingTarget,
    edgeToolbar,
    relationshipTagCatalog,
    edgeViolations,
  } = controller.state;
  const { closeCanvasContextMenu, createGraphDocument, setEdgeToolbarState, persistEdgeToolbar, quickFixEdge, fixAllEdgeViolations, closeNodeContextMenu, closeEdgeContextMenu, deleteEdgeFromContextMenu, setNodeColor, deleteNode, exportNodePdf, runCommandTask, openNodeInRightRail, openNodeInFullView } = controller.actions;
  const [relationshipTagInput, setRelationshipTagInput] = useState<string>("");
  const [commandMenuTasks, setCommandMenuTasks] = useState<{ nodeId: string; tasks: CommandTaskInfo[] } | null>(null);
  const nodeMenuRef = useRef<HTMLDivElement | null>(null);
  // Clamped top/left for the node context menu: the menu lives inside the
  // canvas shell (overflow hidden), so without clamping it is cut off when
  // opened near the shell's bottom or right edge.
  const [nodeMenuPosition, setNodeMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const edgeMenuRef = useRef<HTMLDivElement | null>(null);
  const [edgeMenuPosition, setEdgeMenuPosition] = useState<{ x: number; y: number } | null>(null);

  // When the context menu opens on a command node, load its Taskfile task
  // inventory for the Run section.
  useEffect(() => {
    if (nodeContextMenu === null) {
      setCommandMenuTasks(null);
      return;
    }
    const nodeId = nodeContextMenu.nodeId;
    const node = controller.state.graphCanvasNodes.find((item) => item.id === nodeId);
    if (node === undefined || node.data.type !== "command") {
      setCommandMenuTasks(null);
      return;
    }
    let cancelled = false;
    loadCommandTasks(nodeId)
      .then((tasks) => {
        if (!cancelled) {
          setCommandMenuTasks({ nodeId, tasks });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCommandMenuTasks({ nodeId, tasks: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [nodeContextMenu, controller.state.graphCanvasNodes]);

  const toolbarEdgeViolations = edgeToolbar === null
    ? []
    : graphCanvasEdgeViolations(
        { source: edgeToolbar.sourceId, target: edgeToolbar.targetId, relationships: edgeToolbar.relationships },
        controller.state.edgeViolations,
      );

  useEffect(() => {
    setRelationshipTagInput("");
  }, [edgeToolbar?.edgeId]);

  // Keep the node context menu inside the canvas shell: measure it after
  // render (and again once async task rows arrive and change its height),
  // then clamp against the shell's box. Runs synchronously before paint, so
  // the menu never flashes at an overflowing position.
  useLayoutEffect(() => {
    if (nodeContextMenu === null) {
      setNodeMenuPosition(null);
      return;
    }
    const menu = nodeMenuRef.current;
    if (menu === null) {
      return;
    }
    const shell = menu.offsetParent;
    const shellWidth = shell instanceof HTMLElement ? shell.clientWidth : 0;
    const shellHeight = shell instanceof HTMLElement ? shell.clientHeight : 0;
    const margin = 8;
    const x = Math.max(margin, Math.min(nodeContextMenu.x, shellWidth - menu.offsetWidth - margin));
    const y = Math.max(margin, Math.min(nodeContextMenu.y, shellHeight - menu.offsetHeight - margin));
    setNodeMenuPosition({ x, y });
  }, [nodeContextMenu, commandMenuTasks]);

  // Same clamping for the edge context menu.
  useLayoutEffect(() => {
    if (edgeContextMenu === null) {
      setEdgeMenuPosition(null);
      return;
    }
    const menu = edgeMenuRef.current;
    if (menu === null) {
      return;
    }
    const shell = menu.offsetParent;
    const shellWidth = shell instanceof HTMLElement ? shell.clientWidth : 0;
    const shellHeight = shell instanceof HTMLElement ? shell.clientHeight : 0;
    const margin = 8;
    const x = Math.max(margin, Math.min(edgeContextMenu.x, shellWidth - menu.offsetWidth - margin));
    const y = Math.max(margin, Math.min(edgeContextMenu.y, shellHeight - menu.offsetHeight - margin));
    setEdgeMenuPosition({ x, y });
  }, [edgeContextMenu]);

  // Close the edge context menu on Escape.
  useEffect(() => {
    if (edgeContextMenu === null) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeEdgeContextMenu();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [edgeContextMenu, closeEdgeContextMenu]);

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
          ref={nodeMenuRef}
          className="canvas-context-menu canvas-node-context-menu"
          style={{ left: nodeMenuPosition?.x ?? nodeContextMenu.x, top: nodeMenuPosition?.y ?? nodeContextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <button
            type="button"
            className="flow-dropdown-item"
            onClick={() => openNodeInRightRail(nodeContextMenu.nodeId)}
          >
            <PanelRight size={13} /> Open in right pane
          </button>
          <button
            type="button"
            className="flow-dropdown-item"
            onClick={() => openNodeInFullView(nodeContextMenu.nodeId)}
          >
            <Maximize2 size={13} /> Open full view
          </button>
          <div className="canvas-context-menu-separator" />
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
          {commandMenuTasks !== null && commandMenuTasks.nodeId === nodeContextMenu.nodeId && commandMenuTasks.tasks.length > 0 && (
            <>
              <div className="canvas-context-menu-separator" />
              <div className="canvas-context-menu-header">
                <span><Play size={12} /> Run</span>
              </div>
              {commandMenuTasks.tasks.map((task) => (
                <button
                  key={task.name}
                  type="button"
                  className="flow-dropdown-item"
                  title={task.desc !== "" ? task.desc : `Run ${task.name}`}
                  onClick={() => runCommandTask(commandMenuTasks.nodeId, task.name)}
                >
                  <Play size={13} /> {task.name}
                </button>
              ))}
            </>
          )}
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

      {edgeContextMenu && (
        <div
          ref={edgeMenuRef}
          className="canvas-context-menu canvas-node-context-menu"
          style={{ left: edgeMenuPosition?.x ?? edgeContextMenu.x, top: edgeMenuPosition?.y ?? edgeContextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="canvas-context-menu-header">
            <span><Unlink size={12} /> Edge</span>
            <button
              type="button"
              className="canvas-node-context-menu-close"
              onClick={closeEdgeContextMenu}
              aria-label="Close edge menu"
            >
              <X size={12} />
            </button>
          </div>
          <button
            type="button"
            className="flow-dropdown-item"
            data-variant="destructive"
            title="Remove this link between the two nodes"
            onClick={() => deleteEdgeFromContextMenu(edgeContextMenu.edgeId)}
          >
            <Trash2 size={13} /> Delete edge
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