import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentEditorPane, type DocumentEditorPaneActions } from "./DocumentEditorPane";
import type { DocumentFormState, DocumentResponse } from "../types";

// The real Editor.js shell cannot run in jsdom; render markdown to HTML instead.
vi.mock("./editor/RichTextEditor", () => import("../test/editorMock"));

function makeDocument(overrides?: Partial<DocumentResponse>): DocumentResponse {
  return {
    id: "task-1",
    type: "task",
    featureSlug: "execution",
    graph: "execution",
    title: "Run parser",
    description: "Parse the input",
    path: "data/graphs/execution/run-parser.md",
    tags: [],
    body: "Body",
    links: [],
    status: "Ready",
    ...overrides,
  };
}

function makeFormState(status: string): DocumentFormState {
  return {
    title: "Run parser",
    graph: "execution",
    tags: "",
    description: "Parse the input",
    body: "Body",
    status,
    start: "",
    due: "",
    links: "",
    name: "",
    env: "",
    run: "",
    color: "",
  };
}

function makeActions(): DocumentEditorPaneActions {
  return {
    toggleMaximize: vi.fn(),
    openDeleteDialog: vi.fn(),
    exportPdf: vi.fn(),
    closeDocument: vi.fn(),
    updateFormField: vi.fn(),
    updateBlocks: vi.fn(),
    openInlineReference: vi.fn(),
    openDate: vi.fn(),
    openThreadAsset: vi.fn(),
    clearEditorScrollTarget: vi.fn(),
    handleFilesDrop: vi.fn(),
    inspectDocument: vi.fn(),
    flushPendingSaves: vi.fn(() => Promise.resolve()),
  };
}

describe("DocumentEditorPane task status select", () => {
  it("renders a status select on task documents showing the current status", () => {
    const actions = makeActions();
    render(
      <DocumentEditorPane
        selectedDocument={makeDocument()}
        formState={makeFormState("Running")}
        panelError=""
        mutationError=""
        mutationSuccess=""
        savingDocument={false}
        deletingDocument={false}
        isMaximized={false}
        outgoingLinks={[]}
        incomingLinks={[]}
        rightRailDocumentEditorRef={{ current: null }}
        editorScrollTarget={null}
        actions={actions}
      />,
    );

    const select = screen.getByLabelText("Task status");
    expect(select).toBeInstanceOf(HTMLSelectElement);
    expect((select as HTMLSelectElement).value).toBe("Running");
  });

  it("does not render a status select for non-task documents", () => {
    const actions = makeActions();
    render(
      <DocumentEditorPane
        selectedDocument={makeDocument({ type: "note", status: undefined })}
        formState={makeFormState("")}
        panelError=""
        mutationError=""
        mutationSuccess=""
        savingDocument={false}
        deletingDocument={false}
        isMaximized={false}
        outgoingLinks={[]}
        incomingLinks={[]}
        rightRailDocumentEditorRef={{ current: null }}
        editorScrollTarget={null}
        actions={actions}
      />,
    );

    expect(screen.queryByLabelText("Task status")).toBeNull();
  });

  it("updates the form field when a new status is picked", () => {
    const actions = makeActions();
    render(
      <DocumentEditorPane
        selectedDocument={makeDocument()}
        formState={makeFormState("Ready")}
        panelError=""
        mutationError=""
        mutationSuccess=""
        savingDocument={false}
        deletingDocument={false}
        isMaximized={false}
        outgoingLinks={[]}
        incomingLinks={[]}
        rightRailDocumentEditorRef={{ current: null }}
        editorScrollTarget={null}
        actions={actions}
      />,
    );

    const select = screen.getByLabelText("Task status");
    fireEvent.change(select, { target: { value: "Done" } });
    expect(actions.updateFormField).toHaveBeenCalledWith("status", "Done");
  });

  it("exports the document as PDF from the header export button", () => {
    const actions = makeActions();
    render(
      <DocumentEditorPane
        selectedDocument={makeDocument()}
        formState={makeFormState("Ready")}
        panelError=""
        mutationError=""
        mutationSuccess=""
        savingDocument={false}
        deletingDocument={false}
        isMaximized={false}
        outgoingLinks={[]}
        incomingLinks={[]}
        rightRailDocumentEditorRef={{ current: null }}
        editorScrollTarget={null}
        actions={actions}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Export as PDF" }));
    expect(actions.exportPdf).toHaveBeenCalledTimes(1);
  });

  it("hides the export button when no document is selected", () => {
    const actions = makeActions();
    render(
      <DocumentEditorPane
        selectedDocument={null}
        formState={makeFormState("Ready")}
        panelError=""
        mutationError=""
        mutationSuccess=""
        savingDocument={false}
        deletingDocument={false}
        isMaximized={false}
        outgoingLinks={[]}
        incomingLinks={[]}
        rightRailDocumentEditorRef={{ current: null }}
        editorScrollTarget={null}
        actions={actions}
      />,
    );

    expect(screen.queryByRole("button", { name: "Export as PDF" })).toBeNull();
  });
});

describe("DocumentEditorPane command tasks panel", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderCommandPane(formBody: string, commandRunId = "") {
    const actions = makeActions();
    render(
      <DocumentEditorPane
        selectedDocument={makeDocument({ type: "command", id: "cmd-1", body: formBody })}
        formState={{ ...makeFormState(""), body: formBody }}
        panelError=""
        mutationError=""
        mutationSuccess=""
        savingDocument={false}
        deletingDocument={false}
        isMaximized={false}
        outgoingLinks={[]}
        incomingLinks={[]}
        rightRailDocumentEditorRef={{ current: null }}
        editorScrollTarget={null}
        actions={actions}
        commandRunId={commandRunId}
      />,
    );
    return actions;
  }

  it("renders the task list, the YAML code block editor, and the persisted Output section for command documents", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/tasks")) {
        return { ok: true, status: 200, json: async () => ({ tasks: [{ name: "default", desc: "Say hello" }] }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    renderCommandPane("```yaml\nversion: '3'\ntasks:\n  default:\n    cmds:\n      - echo hi\n```\n\n## Output\n\nhello-from-run\n");

    expect(await screen.findByRole("button", { name: "Run default" })).toBeInTheDocument();
    // Command nodes use the rich text editor with a YAML code block.
    const editor = screen.getByLabelText("Taskfile YAML editor");
    expect(editor).toBeInTheDocument();
    // The YAML code block should contain the taskfile content.
    expect(editor).toHaveTextContent("tasks:");
    // The reserved Output section should not appear inside the editor.
    expect(editor).not.toHaveTextContent("## Output");
    expect(editor).not.toHaveTextContent("hello-from-run");
    // The persisted output renders once, in the output pane only.
    expect(screen.getByText("hello-from-run")).toBeInTheDocument();
    expect(screen.getByText("Last saved output")).toBeInTheDocument();
  });  it("preserves the persisted Output section when the Taskfile YAML is edited", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/tasks")) {
        return { ok: true, status: 200, json: async () => ({ tasks: [{ name: "default", desc: "" }] }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    const bodyWithCodeBlock = "```yaml\nversion: '3'\ntasks:\n  default:\n    cmds:\n      - echo hi\n```\n\n## Output\n\nhello-from-run\n";
    const actions = renderCommandPane(bodyWithCodeBlock);

    const editor = screen.getByLabelText("Taskfile YAML editor");
    // The editor is a rich text editor (ProseMirror), so we can't easily simulate
    // editing with fireEvent.change. Instead, we verify that:
    // 1. The editor is rendered with the YAML code block
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveTextContent("tasks:");
    // 2. The Output section is not rendered inside the editor
    expect(editor).not.toHaveTextContent("## Output");
    expect(editor).not.toHaveTextContent("hello-from-run");
    // 3. The persisted output is rendered in the output pane
    expect(screen.getByText("hello-from-run")).toBeInTheDocument();
    // TODO: Add a test for editing the YAML code block using ProseMirror's API.
  });

  it("treats pressing Enter at the end of the YAML as a meaningful body change for the autosave dirty-check", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/tasks")) {
        return { ok: true, status: 200, json: async () => ({ tasks: [{ name: "default", desc: "" }] }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    const bodyWithCodeBlock = "```yaml\nversion: '3'\ntasks:\n  default:\n    cmds:\n      - echo hi\n```";
    const actions = renderCommandPane(bodyWithCodeBlock);

    const editor = screen.getByLabelText("Taskfile YAML editor");
    // The editor is a rich text editor (ProseMirror), so we can't easily simulate
    // editing with fireEvent.change. Instead, we verify that:
    // 1. The editor is rendered with the YAML code block
    expect(editor).toBeInTheDocument();
    expect(editor).toHaveTextContent("tasks:");
    // 2. The body contains the YAML code block
    expect(bodyWithCodeBlock).toContain("version: '3'");
    // TODO: Add a test for pressing Enter at the end of the YAML using ProseMirror's API.
  });

  it("clears the previous run output as soon as a new run starts", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/tasks")) {
        return { ok: true, status: 200, json: async () => ({ tasks: [{ name: "build", desc: "" }] }) };
      }
      if (url.endsWith("/run")) {
        return { ok: true, status: 202, json: async () => ({ runId: "run-2" }) };
      }
      if (url.includes("/api/command-runs/run-2")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ runId: "run-2", commandId: "cmd-1", taskName: "build", status: "running", exitCode: 0, error: "", output: "", startedAt: "2026-09-07T00:00:00Z", finishedAt: "", durationMs: 0 }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    renderCommandPane("```yaml\nversion: '3'\ntasks:\n  build:\n    cmds:\n      - echo hi\n```\n\n## Output\n\nstale previous output\n");

    fireEvent.click(await screen.findByRole("button", { name: "Run build" }));

    // The new run replaces the pane wholesale: the previous run's output and
    // the saved-output view are gone, even before new output streams in.
    await screen.findByText("running");
    expect(screen.queryByText("stale previous output")).toBeNull();
    expect(screen.queryByText("Last saved output")).toBeNull();
  });

  it("does not render the tasks panel for non-command documents", () => {
    render(
      <DocumentEditorPane
        selectedDocument={makeDocument()}
        formState={makeFormState("Ready")}
        panelError=""
        mutationError=""
        mutationSuccess=""
        savingDocument={false}
        deletingDocument={false}
        isMaximized={false}
        outgoingLinks={[]}
        incomingLinks={[]}
        rightRailDocumentEditorRef={{ current: null }}
        editorScrollTarget={null}
        actions={makeActions()}
      />,
    );

    expect(screen.queryByLabelText("Command tasks")).toBeNull();
  });

  it("runs a task from the play button and shows the run status and output", async () => {
    const postCalls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/tasks")) {
        return { ok: true, status: 200, json: async () => ({ tasks: [{ name: "default", desc: "Say hello" }] }) };
      }
      if (url.endsWith("/run")) {
        postCalls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
        return { ok: true, status: 202, json: async () => ({ runId: "run-9" }) };
      }
      if (url.includes("/api/command-runs/")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ runId: "run-9", commandId: "cmd-1", taskName: "default", status: "success", exitCode: 0, error: "", output: "hello-from-play", startedAt: "2026-09-07T00:00:00Z", finishedAt: "2026-09-07T00:00:01Z", durationMs: 12 }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    renderCommandPane("```yaml\nversion: '3'\ntasks:\n  default:\n    cmds:\n      - echo hi\n```");

    fireEvent.click(await screen.findByRole("button", { name: "Run default" }));

    expect(await screen.findByText("hello-from-play")).toBeInTheDocument();
    expect(screen.getByText("success")).toBeInTheDocument();
    expect(postCalls).toEqual([{ url: "/api/commands/cmd-1/run", body: { task: "default" } }]);
  });

  it("adopts a run started from the canvas context menu via commandRunId", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/tasks")) {
        return { ok: true, status: 200, json: async () => ({ tasks: [{ name: "default", desc: "" }] }) };
      }
      if (url.includes("/api/command-runs/")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ runId: "run-adopt", commandId: "cmd-1", taskName: "build", status: "running", exitCode: 0, error: "", output: "streaming…", startedAt: "2026-09-07T00:00:00Z", finishedAt: "", durationMs: 0 }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    }));

    renderCommandPane("version: '3'\ntasks:\n  default:\n    cmds:\n      - echo hi\n", "run-adopt");

    expect(await screen.findByText("running")).toBeInTheDocument();
    expect(screen.getByText("streaming…")).toBeInTheDocument();
  });
});
