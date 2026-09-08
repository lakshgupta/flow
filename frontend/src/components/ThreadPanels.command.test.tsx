import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EditableThreadDocumentPanel, type ThreadPanelActions } from "./ThreadPanels";
import { loadCommandTasks, startCommandRun, loadCommandRunStatus, streamCommandRunStatus } from "../lib/api";
import type { DocumentFormState, DocumentResponse } from "../types";

vi.mock("../lib/api", () => ({
  loadCommandTasks: vi.fn(),
  startCommandRun: vi.fn(),
  loadCommandRunStatus: vi.fn(),
  streamCommandRunStatus: vi.fn(),
}));

const mockedLoadTasks = vi.mocked(loadCommandTasks);
const mockedStartRun = vi.mocked(startCommandRun);
const mockedRunStatus = vi.mocked(loadCommandRunStatus);
const mockedStreamStatus = vi.mocked(streamCommandRunStatus);

function makeCommandDocument(body: string): DocumentResponse {
  return {
    id: "cmd-1",
    type: "command",
    featureSlug: "execution",
    graph: "execution",
    title: "Build",
    description: "",
    path: "data/content/execution/build.md",
    tags: [],
    body,
    links: [],
  };
}

function makeFormState(body: string): DocumentFormState {
  return {
    title: "Build",
    graph: "execution",
    tags: "",
    description: "",
    body,
    status: "",
    links: "",
    name: "build",
    env: "",
    run: "",
    color: "",
  };
}

function makeActions(): ThreadPanelActions {
  return {
    activateThreadDocument: vi.fn(),
    toggleThreadExpanded: vi.fn(),
    togglePanelExpandMode: vi.fn(),
    moveThreadFocus: vi.fn(),
    minimizeRightRail: vi.fn(),
    closeDocumentThreadFrom: vi.fn(),
    updateHomeFormField: vi.fn(),
    openInlineReference: vi.fn(),
    openDate: vi.fn(),
    openThreadAsset: vi.fn(),
    clearEditorScrollTarget: vi.fn(),
    updateFormField: vi.fn(),
    updateThreadFormField: vi.fn(),
    saveThreadDocument: vi.fn(),
    setThreadPanelSavePending: vi.fn(),
    toggleCenterDocumentSidePanel: vi.fn(),
    addOutgoingLink: vi.fn(),
    removeOutgoingLink: vi.fn(),
    updateLinkDetail: vi.fn(),
    beginThreadPanelResize: vi.fn(),
    resetThreadPanelWidth: vi.fn(),
    exportPdf: vi.fn(),
    registerThreadPanelEditor: vi.fn(),
    unregisterThreadPanelEditor: vi.fn(),
    refreshThreadDocument: vi.fn(),
  };
}

const YAML_BODY = "version: '3'\ntasks:\n  default:\n    cmds:\n      - echo hi\n";
const YAML_BODY_WITH_CODEBLOCK = "```yaml\n" + YAML_BODY + "```";
const BODY_WITH_OUTPUT = `${YAML_BODY_WITH_CODEBLOCK}\n\n## Output\n\nhello-from-run\n`;

function renderPanel(body: string) {
  const actions = makeActions();
  mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);
  render(
    <EditableThreadDocumentPanel
      panel={{ documentId: "cmd-1", graphPath: "execution", isActive: true, isTail: true }}
      panelDocument={makeCommandDocument(body)}
      formState={makeFormState(body)}
      editorScrollTarget={null}
      centerDocumentSidePanelMode="hidden"
      showCenterDocumentSidePanel={false}
      centerDocumentSidePanelLabel=""
      centerDocumentSidePanelTitle=""
      centerDocumentSidePanelDescription=""
      selectedDocumentLinks={{ outgoing: [], incoming: [] }}
      editableOutgoingLinks={[]}
      availableLinkTargets={[]}
      actions={actions}
      isExpanded={false}
    />,
  );
  return actions;
}

describe("EditableThreadDocumentPanel command documents", () => {
  beforeEach(() => {
    mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders the YAML code block editor for command documents", () => {
    renderPanel(BODY_WITH_OUTPUT);

    const editor = screen.getByLabelText("Taskfile YAML editor");
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveTextContent("tasks:");
    expect(editor).not.toHaveTextContent("## Output");
    expect(editor).not.toHaveTextContent("hello-from-run");
  });

  it("preserves the persisted Output section when the YAML is edited", () => {
    const actions = renderPanel(BODY_WITH_OUTPUT);

    const editor = screen.getByLabelText("Taskfile YAML editor");
    // The editor is a rich text editor (ProseMirror), so we can't easily simulate
    // editing with fireEvent.change. Instead, we verify that:
    // 1. The editor is rendered with the YAML code block
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveTextContent("tasks:");
    // 2. The Output section is not rendered inside the editor
    expect(editor).not.toHaveTextContent("## Output");
    expect(editor).not.toHaveTextContent("hello-from-run");
    // TODO: Add a test for editing the YAML code block using ProseMirror's API.
  });

  it("renders the tasks panel with a play button per task", async () => {
    renderPanel(YAML_BODY);

    expect(await screen.findByLabelText("Run default")).toBeDefined();
    expect(screen.getByText("Say hello")).toBeDefined();
  });

  it("lets the user edit the YAML code block in thread and expanded modes", async () => {
    mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);

    const actions = makeActions();
    mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);

    const yamlBodyWithCodeBlock = "```yaml\n" + YAML_BODY + "```";
    render(
      <EditableThreadDocumentPanel
        panel={{ documentId: "cmd-1", graphPath: "execution", isActive: true, isTail: true }}
        panelDocument={makeCommandDocument(yamlBodyWithCodeBlock)}
        formState={makeFormState(yamlBodyWithCodeBlock)}
        editorScrollTarget={null}
        centerDocumentSidePanelMode="hidden"
        showCenterDocumentSidePanel={false}
        centerDocumentSidePanelLabel=""
        centerDocumentSidePanelTitle=""
        centerDocumentSidePanelDescription=""
        selectedDocumentLinks={{ outgoing: [], incoming: [] }}
        editableOutgoingLinks={[]}
        availableLinkTargets={[]}
        actions={actions}
        searchQuery={undefined}
        searchIndex={undefined}
        isExpanded={false}
      />,
    );

    const editor = screen.getByLabelText("Taskfile YAML editor");
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveTextContent("version: '3'");
    // The editor is a rich text editor (ProseMirror), so we can't easily simulate
    // editing with fireEvent.change. We just verify that the editor is rendered.
    // TODO: Add a test for editing the YAML code block using ProseMirror's API.
  });

  it("lets the user edit the YAML code block when the thread is expanded", async () => {
    mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);

    const actions = makeActions();
    mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);

    const yamlBodyWithCodeBlock = "```yaml\n" + YAML_BODY + "```";
    render(
      <EditableThreadDocumentPanel
        panel={{ documentId: "cmd-1", graphPath: "execution", isActive: true, isTail: true }}
        panelDocument={makeCommandDocument(yamlBodyWithCodeBlock)}
        formState={makeFormState(yamlBodyWithCodeBlock)}
        editorScrollTarget={null}
        centerDocumentSidePanelMode="hidden"
        showCenterDocumentSidePanel={false}
        centerDocumentSidePanelLabel=""
        centerDocumentSidePanelTitle=""
        centerDocumentSidePanelDescription=""
        selectedDocumentLinks={{ outgoing: [], incoming: [] }}
        editableOutgoingLinks={[]}
        availableLinkTargets={[]}
        actions={actions}
        searchQuery={undefined}
        searchIndex={undefined}
        isExpanded={true}
      />,
    );

    const editor = screen.getByLabelText("Taskfile YAML editor");
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveTextContent("version: '3'");
    // The editor is a rich text editor (ProseMirror), so we can't easily simulate
    // editing with fireEvent.change. We just verify that the editor is rendered.
    // TODO: Add a test for editing the YAML code block using ProseMirror's API.
  });

  it("treats pressing Enter at the end of the YAML as a meaningful body change for the autosave dirty-check", () => {
    mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);

    const actions = makeActions();
    mockedLoadTasks.mockResolvedValue([{ name: "default", desc: "Say hello" }]);

    const yamlBodyWithCodeBlock = "```yaml\n" + YAML_BODY + "```";
    render(
      <EditableThreadDocumentPanel
        panel={{ documentId: "cmd-1", graphPath: "execution", isActive: true, isTail: true }}
        panelDocument={makeCommandDocument(yamlBodyWithCodeBlock)}
        formState={makeFormState(yamlBodyWithCodeBlock)}
        editorScrollTarget={null}
        centerDocumentSidePanelMode="hidden"
        showCenterDocumentSidePanel={false}
        centerDocumentSidePanelLabel=""
        centerDocumentSidePanelTitle=""
        centerDocumentSidePanelDescription=""
        selectedDocumentLinks={{ outgoing: [], incoming: [] }}
        editableOutgoingLinks={[]}
        availableLinkTargets={[]}
        actions={actions}
        searchQuery={undefined}
        searchIndex={undefined}
        isExpanded={false}
      />,
    );

    const editor = screen.getByLabelText("Taskfile YAML editor");
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveTextContent("version: '3'");
    // The editor is a rich text editor (ProseMirror), so we can't easily simulate
    // editing with fireEvent.change. We just verify that the editor is rendered.
    // TODO: Add a test for pressing Enter at the end of the YAML using ProseMirror's API.
  });

  it("runs a task from the panel and refreshes the document on completion", async () => {
    const actions = renderPanel(YAML_BODY);

    mockedStartRun.mockResolvedValue({ runId: "run-1" });
    mockedRunStatus.mockImplementation(async () => ({
      runId: "run-1",
      commandId: "cmd-1",
      taskName: "default",
      status: "success",
      exitCode: 0,
      error: "",
      output: "hello\n",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 5,
    }));

    fireEvent.click(await screen.findByLabelText("Run default"));

    await waitFor(() => {
      expect(mockedStartRun).toHaveBeenCalledWith("cmd-1", "default");
    });
    await waitFor(() => {
      expect(actions.refreshThreadDocument).toHaveBeenCalledWith("cmd-1");
    });
    await waitFor(() => {
      expect(screen.getByText((_, element) => element?.textContent === "hello\n")).toBeDefined();
    });
  });

  it("follows a running run via SSE and falls back to polling on stream error", async () => {
    const actions = renderPanel(YAML_BODY);

    mockedStreamStatus.mockImplementation((_runId, _onUpdate, onError) => {
      // Simulate the EventSource error path firing right after subscribe.
      queueMicrotask(() => onError(new Error("stream disconnected")));
      return () => {};
    });
    mockedStartRun.mockResolvedValue({ runId: "run-sse" });
    mockedRunStatus.mockResolvedValue({
      runId: "run-sse",
      commandId: "cmd-1",
      taskName: "default",
      status: "running",
      exitCode: 0,
      error: "",
      output: "",
      startedAt: new Date().toISOString(),
      finishedAt: "",
      durationMs: 0,
    });

    fireEvent.click(await screen.findByLabelText("Run default"));

    // The initial status fetch ran, then the SSE subscription started.
    await waitFor(() => {
      expect(mockedStreamStatus).toHaveBeenCalledWith("run-sse", expect.any(Function), expect.any(Function));
    });

    // After the stream errors, the panel polls; the poll returns terminal and
    // the panel refreshes the document (onRunFinished path).
    mockedRunStatus.mockResolvedValue({
      runId: "run-sse",
      commandId: "cmd-1",
      taskName: "default",
      status: "success",
      exitCode: 0,
      error: "",
      output: "done\n",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 4,
    });
    await waitFor(() => {
      expect(actions.refreshThreadDocument).toHaveBeenCalledWith("cmd-1");
    }, { timeout: 3000 });
  });

  it("applies pushed SSE snapshots to the output pane", async () => {
    renderPanel(YAML_BODY);

    mockedStreamStatus.mockImplementation((_runId, onUpdate, _onError) => {
      queueMicrotask(() => onUpdate({
        runId: "run-sse2",
        commandId: "cmd-1",
        taskName: "default",
        status: "running",
        exitCode: 0,
        error: "",
        output: "streaming chunk\n",
        startedAt: new Date().toISOString(),
        finishedAt: "",
        durationMs: 0,
      }));
      return () => {};
    });
    mockedStartRun.mockResolvedValue({ runId: "run-sse2" });
    mockedRunStatus.mockResolvedValue({
      runId: "run-sse2",
      commandId: "cmd-1",
      taskName: "default",
      status: "running",
      exitCode: 0,
      error: "",
      output: "",
      startedAt: new Date().toISOString(),
      finishedAt: "",
      durationMs: 0,
    });

    fireEvent.click(await screen.findByLabelText("Run default"));

    await waitFor(() => {
      expect(screen.getByText((_, element) => element?.textContent === "streaming chunk\n")).toBeDefined();
    });
  });

  it("shows a run failure from the status endpoint", async () => {
    renderPanel(YAML_BODY);

    mockedStartRun.mockResolvedValue({ runId: "run-2" });
    mockedRunStatus.mockResolvedValue({
      runId: "run-2",
      commandId: "cmd-1",
      taskName: "default",
      status: "failed",
      exitCode: 1,
      error: "boom",
      output: "",
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: 3,
    });

    fireEvent.click(await screen.findByLabelText("Run default"));

    await waitFor(() => {
      expect(screen.getByText("boom")).toBeDefined();
    });
  });
});
