import { useCallback, useEffect, useMemo, useState } from "react";
import { Play, RefreshCw } from "lucide-react";

import { loadCommandRunStatus, loadCommandTasks, startCommandRun, streamCommandRunStatus, type CommandRunStatus, type CommandTaskInfo } from "../lib/api";
import { commandBodyParts, commandOutputSection, commandTaskfileSource, parseTaskfileYaml } from "../lib/docUtils";

type CommandTasksPanelProps = {
  documentId: string;
  /** Editor body draft; the persisted Output section is parsed from it. */
  body: string;
  /** Run id to adopt as the active run (e.g. started from the canvas context menu). */
  initialRunId?: string;
  /** Called when a run finishes so the host can refresh the document body
   *  (the backend persists the Output section on completion). */
  onRunFinished?: () => void;
};

export function CommandTasksPanel({ documentId, body, initialRunId = "", onRunFinished }: CommandTasksPanelProps) {
  // Parse tasks from the Taskfile YAML code block in the body. Works whether
  // or not a persisted Output section follows the code block.
  const yamlTasks = useMemo(() => parseTaskfileYaml(commandTaskfileSource(body)), [body]);

  // Backend task list: authoritative parse via the real Taskfile engine
  // (includes desc resolution the lightweight local parser may miss).
  const [backendTasks, setBackendTasks] = useState<CommandTaskInfo[]>([]);
  const [tasksError, setTasksError] = useState("");
  const [loadingTasks, setLoadingTasks] = useState(false);
  const [activeRun, setActiveRun] = useState<CommandRunStatus | null>(null);
  const [runError, setRunError] = useState("");
  const [starting, setStarting] = useState(false);
  // Stream mode for the active run: "sse" pushes snapshots over
  // Server-Sent Events; "poll" is the fallback when SSE fails or is
  // unsupported. Resolved per run, starting on SSE.
  const [streamMode, setStreamMode] = useState<"sse" | "poll">("sse");
  const [activeRunId, setActiveRunId] = useState("");

  const refreshTasks = useCallback(() => {
    setLoadingTasks(true);
    loadCommandTasks(documentId)
      .then((loaded) => {
        setBackendTasks(loaded);
        setTasksError("");
      })
      .catch((err: unknown) => setTasksError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoadingTasks(false));
  }, [documentId]);

  // Fetch the backend task list on mount and whenever the command changes.
  useEffect(() => {
    refreshTasks();
  }, [refreshTasks]);

  // A body change (Taskfile edit or post-run Output persistence) resets the
  // live-run pane: the next render shows the new persisted state.
  useEffect(() => {
    setActiveRun(null);
    setRunError("");
  }, [yamlTasks]);

  // Display list: backend tasks overlaid with locally parsed YAML tasks so a
  // just-edited Taskfile lists new tasks before the next backend refresh.
  const tasks = useMemo(() => {
    const byName = new Map<string, CommandTaskInfo>();
    for (const t of backendTasks) {
      byName.set(t.name, { ...t });
    }
    for (const t of yamlTasks) {
      const existing = byName.get(t.name);
      byName.set(
        t.name,
        existing ? { name: existing.name, desc: t.desc !== "" ? t.desc : existing.desc } : { ...t },
      );
    }
    return Array.from(byName.values());
  }, [backendTasks, yamlTasks]);

  // Adopt a run started elsewhere (canvas context menu): fetch its current
  // snapshot once, then follow it through the streaming effect below.
  useEffect(() => {
    if (initialRunId === "") {
      return;
    }
    let cancelled = false;
    setStreamMode("sse");
    setActiveRunId(initialRunId);
    loadCommandRunStatus(initialRunId)
      .then((status) => {
        if (!cancelled) {
          setActiveRun(status);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [initialRunId]);

  // Follow the active run: SSE pushes each snapshot (output chunks and status
  // transitions) and closes after the terminal event; polling is the fallback
  // when SSE errors or is unsupported. Placeholder runs (runId "") have no
  // backend identity yet; the first real status lands via runTask's promise
  // chain, which also sets activeRunId.
  useEffect(() => {
    if (activeRun === null || activeRunId === "" || activeRun.status !== "running") {
      return;
    }

    const applyStatus = (status: CommandRunStatus) => {
      setActiveRun(status);
      if (status.status !== "running" && onRunFinished !== undefined) {
        onRunFinished();
      }
    };

    if (streamMode === "sse") {
      return streamCommandRunStatus(
        activeRunId,
        applyStatus,
        () => setStreamMode("poll"),
      );
    }

    const timer = window.setInterval(() => {
      loadCommandRunStatus(activeRunId)
        .then(applyStatus)
        .catch(() => {});
    }, 500);
    return () => window.clearInterval(timer);
  }, [activeRun, activeRunId, streamMode, onRunFinished]);

  const runTask = useCallback(
    (taskName: string) => {
      setStarting(true);
      setRunError("");
      // Swap the pane to a placeholder for the new run immediately: the
      // output area is cleared and the previous run's output never carries
      // over — each run replaces the pane content wholesale.
      setActiveRun({
        runId: "",
        commandId: documentId,
        taskName,
        status: "running",
        exitCode: 0,
        error: "",
        output: "",
        startedAt: new Date().toISOString(),
        finishedAt: "",
        durationMs: 0,
      });
      setStreamMode("sse");
      setActiveRunId("");
      startCommandRun(documentId, taskName)
        .then((start) => {
          setActiveRunId(start.runId);
          return loadCommandRunStatus(start.runId);
        })
        .then((status) => {
          setActiveRun(status);
          if (status.status !== "running" && onRunFinished !== undefined) {
            onRunFinished();
          }
        })
        .catch((err: unknown) => {
          setActiveRun(null);
          setRunError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => setStarting(false));
    },
    [documentId, onRunFinished],
  );

  const persistedOutput = commandOutputSection(body);
  const liveOutput = activeRun?.output ?? "";

  return (
    <section className="detail-section command-tasks-section" aria-label="Command tasks">
      <h4>
        Tasks
        <button type="button" className="command-task-refresh" onClick={refreshTasks} aria-label="Refresh task list" title="Refresh task list">
          <RefreshCw size={12} />
        </button>
      </h4>
      {tasksError !== "" && <p className="status-line status-line-error">{tasksError}</p>}
      <div className="command-task-list">
        {tasks.map((task) => (
          <div key={task.name} className="command-task-row">
            <button
              type="button"
              className="command-task-run"
              onClick={() => runTask(task.name)}
              disabled={starting}
              aria-label={`Run ${task.name}`}
              title={`Run ${task.name}`}
            >
              <Play size={12} />
            </button>
            <span className="command-task-name">{task.name}</span>
            {task.desc !== "" && <span className="command-task-desc">{task.desc}</span>}
          </div>
        ))}
        {tasks.length === 0 && !loadingTasks && tasksError === "" && (
          <p className="status-line">No runnable tasks defined in this Taskfile.</p>
        )}
      </div>
      {runError !== "" && <p className="status-line status-line-error">{runError}</p>}
      {activeRun !== null ? (
        <div className="command-run-output" aria-live="polite">
          <div className="command-run-status">
            <span className={`command-run-badge command-run-badge-${activeRun.status}`}>{activeRun.status}</span>
            <span className="command-run-task">{activeRun.taskName}</span>
            {activeRun.status !== "running" && (
              <span className="command-run-meta">
                exit {activeRun.exitCode} · {activeRun.durationMs} ms
              </span>
            )}
          </div>
          {activeRun.error !== "" && <p className="status-line status-line-error">{activeRun.error}</p>}
          <pre className="run-block">{liveOutput !== "" ? liveOutput : activeRun.status === "running" ? "" : "(no output)"}</pre>
        </div>
      ) : persistedOutput !== "" ? (
        <div className="command-run-output">
          <div className="command-run-status">
            <span className="command-run-meta">Last saved output</span>
          </div>
          <pre className="run-block">{persistedOutput}</pre>
        </div>
      ) : null}
    </section>
  );
}
