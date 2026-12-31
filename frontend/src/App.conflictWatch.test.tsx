import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  workspaceResponse,
  graphTreeResponse,
  emptyGraphLists,
  noteGraphs,
  installFetchMock,
  jsonResponse,
  findSidebarTreeButton,
  expandSidebarGraph,
  renderApp,
} from "./App.test-utils";
import { loadPendingConflicts } from "./lib/conflictStorage";

type MockServer = {
  document: ReturnType<typeof documentWith>;
  snapshotRevision: number;
  putConflictCodes: number;
  putBodies: Array<Record<string, unknown>>;
};

function documentWith(title: string, body: string, revision: number) {
  return {
    id: "note-1",
    type: "note",
    featureSlug: "execution",
    graph: "execution",
    title,
    description: "Execution overview",
    path: "data/graphs/execution/overview.md",
    tags: [],
    body,
    links: [],
    relatedNoteIds: [],
    updatedAt: revision === 1 ? "2026-12-30T10:00:00Z" : `2026-12-30T10:00:0${Math.min(revision, 9)}Z`,
    revision,
  };
}

async function openNote() {
  await screen.findByText("Execution");
  await expandSidebarGraph("Execution");
  const fileButton = await findSidebarTreeButton("overview.md", "file");
  await userEvent.click(fileButton);
  await screen.findByRole("textbox", { name: "Document title" });
}

function installDocumentWatchMock(server: MockServer) {
  return installFetchMock((url, init) => {
    if (url === "/api/workspace") {
      return workspaceResponse;
    }
    if (url === "/api/graphs") {
      return graphTreeResponse;
    }
    if (url === "/api/graphs/note") {
      return noteGraphs("execution");
    }
    if (url === "/api/graphs/task") {
      return emptyGraphLists.tasks;
    }
    if (url === "/api/graphs/command") {
      return emptyGraphLists.commands;
    }
    if (url.startsWith("/api/document-snapshots")) {
      const ids = new URL(url, "http://localhost").searchParams.get("ids")?.split(",") ?? [];
      const snapshots = [];
      if (ids.includes("home")) {
        snapshots.push({ id: "home", exists: true, revision: 1 });
      }
      if (ids.includes("note-1")) {
        snapshots.push({ id: "note-1", exists: true, revision: server.snapshotRevision });
      }
      return snapshots;
    }
    if (url === "/api/documents/note-1") {
      if ((init?.method ?? "GET") === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        server.putBodies.push(body);
        if (server.putConflictCodes > 0) {
          server.putConflictCodes -= 1;
          const nextRevision = (server.document.revision ?? 1) + 1;
          server.document = documentWith("Overview external 3", "External body 3\n", nextRevision);
          server.snapshotRevision = nextRevision;
          return jsonResponse({ error: "document conflict: revised again" }, { status: 409 });
        }
        const nextRevision = (server.document.revision ?? 1) + 1;
        server.document = {
          ...server.document,
          title: String(body.title ?? server.document.title),
          description: String(body.description ?? server.document.description),
          graph: String(body.graph ?? server.document.graph),
          body: String(body.body ?? server.document.body),
          revision: nextRevision,
          updatedAt: documentWith("", "", nextRevision).updatedAt,
        };
        server.snapshotRevision = nextRevision;
        return server.document;
      }
      return server.document;
    }
    throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
  });
}

function conflictReviewRegion(): HTMLElement {
  return screen.getByRole("region", { name: "Conflict review" });
}

async function createConflict(server: MockServer, localTitle = "My local draft") {
  server.snapshotRevision = 2;
  server.document = documentWith("Overview external", "External body\n", 2);
  const titleInput = screen.getByRole("textbox", { name: "Document title" });
  await act(async () => {
    fireEvent.change(titleInput, { target: { value: localTitle } });
    await new Promise((resolve) => setTimeout(resolve, 600));
  });
  await screen.findByRole("button", { name: "Keep my version" });
}

describe("App external document watch", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("refreshes a clean open document when its revision changes on the server", async () => {
    const server: MockServer = {
      document: documentWith("Overview", "Overview body\n", 1),
      snapshotRevision: 1,
      putConflictCodes: 0,
      putBodies: [],
    };
    const fetchMock = installDocumentWatchMock(server);

    renderApp();
    await openNote();
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview");

    server.snapshotRevision = 2;
    server.document = documentWith("Overview external", "External body\n", 2);

    await waitFor(
      () => {
        expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview external");
      },
      { timeout: 4000 },
    );

    const putCalls = fetchMock.mock.calls.filter(([url, init]) => {
      const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      return requestURL === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT";
    });
    expect(putCalls).toHaveLength(0);
    expect(server.putBodies).toHaveLength(0);
  });

  it("pauses autosave, keeps the local draft, and shows the diff when an external revision overlaps edits", async () => {
    const server: MockServer = {
      document: documentWith("Overview", "Overview body\n", 1),
      snapshotRevision: 1,
      putConflictCodes: 0,
      putBodies: [],
    };
    const fetchMock = installDocumentWatchMock(server);

    renderApp();
    await openNote();
    await createConflict(server);

    expect(await screen.findByText("Review conflict: Overview external")).toBeInTheDocument();
    const panel = conflictReviewRegion();
    expect(within(panel).getByText("External revision 2")).toBeInTheDocument();
    expect(within(panel).getByText("My local draft")).toBeInTheDocument();
    expect(within(panel).getByText("Overview external")).toBeInTheDocument();
    expect(within(panel).getByRole("group", { name: "Body diff" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("My local draft");

    await act(async () => {
      fireEvent.change(screen.getByRole("textbox", { name: "Document title" }), { target: { value: "My local draft extended" } });
      await new Promise((resolve) => setTimeout(resolve, 600));
    });

    const putCalls = fetchMock.mock.calls.filter(([url, init]) => {
      const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      return requestURL === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT";
    });
    expect(putCalls).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("My local draft extended");
    expect(within(conflictReviewRegion()).getByText("My local draft extended")).toBeInTheDocument();
    expect(loadPendingConflicts(workspaceResponse.workspacePath)["note-1"]?.localState.title).toBe("My local draft extended");
  });

  it("keeps my version with the reviewed baseRevision and refreshes on a newer conflict", async () => {
    const server: MockServer = {
      document: documentWith("Overview", "Overview body\n", 1),
      snapshotRevision: 1,
      putConflictCodes: 1,
      putBodies: [],
    };
    installDocumentWatchMock(server);

    renderApp();
    await openNote();
    await createConflict(server);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Keep my version" }));

    await waitFor(() => {
      expect(screen.getByText("External revision 3")).toBeInTheDocument();
    });
    expect(server.putBodies[0]).toMatchObject({
      title: "My local draft",
      baseRevision: 2,
      baseUpdatedAt: "2026-12-30T10:00:02Z",
    });
    expect(screen.getByRole("button", { name: "Keep my version" })).toBeInTheDocument();
    expect(within(conflictReviewRegion()).getByText("My local draft")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep my version" }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Keep my version" })).not.toBeInTheDocument();
    });
    expect(server.putBodies).toHaveLength(2);
    expect(server.putBodies[1]).toMatchObject({
      title: "My local draft",
      baseRevision: 3,
    });
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("My local draft");
    expect(loadPendingConflicts(workspaceResponse.workspacePath)).toEqual({});
  });

  it("uses the external version and clears the pending draft", async () => {
    const server: MockServer = {
      document: documentWith("Overview", "Overview body\n", 1),
      snapshotRevision: 1,
      putConflictCodes: 0,
      putBodies: [],
    };
    const fetchMock = installDocumentWatchMock(server);

    renderApp();
    await openNote();
    await createConflict(server);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Use external version" }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Use external version" })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview external");
    expect(loadPendingConflicts(workspaceResponse.workspacePath)).toEqual({});
    const putCalls = fetchMock.mock.calls.filter(([url, init]) => {
      const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      return requestURL === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT";
    });
    expect(putCalls).toHaveLength(0);
  });

  it("coalesces multiple external updates into one conflict panel", async () => {
    const server: MockServer = {
      document: documentWith("Overview", "Overview body\n", 1),
      snapshotRevision: 1,
      putConflictCodes: 0,
      putBodies: [],
    };
    installDocumentWatchMock(server);

    renderApp();
    await openNote();
    await createConflict(server);
    expect(screen.getAllByRole("button", { name: "Keep my version" })).toHaveLength(1);

    server.snapshotRevision = 3;
    server.document = documentWith("Overview external 3", "External body 3\n", 3);

    await waitFor(
      () => {
        expect(screen.getByText("External revision 3")).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
    expect(screen.getAllByRole("button", { name: "Keep my version" })).toHaveLength(1);
    const panel = conflictReviewRegion();
    expect(within(panel).getByText("My local draft")).toBeInTheDocument();
    expect(within(panel).getByText("Overview external 3")).toBeInTheDocument();
    expect(loadPendingConflicts(workspaceResponse.workspacePath)["note-1"]?.externalRevision).toBe(3);
  });

  it("restores a pending conflict draft after reload and clears it on resolution", async () => {
    const server: MockServer = {
      document: documentWith("Overview", "Overview body\n", 1),
      snapshotRevision: 1,
      putConflictCodes: 0,
      putBodies: [],
    };
    installDocumentWatchMock(server);

    const firstView = renderApp();
    await openNote();
    await createConflict(server);
    firstView.unmount();

    expect(loadPendingConflicts(workspaceResponse.workspacePath)["note-1"]?.localState.title).toBe("My local draft");

    renderApp();
    expect(await screen.findByText("Review conflict: Overview external")).toBeInTheDocument();
    expect(within(conflictReviewRegion()).getByText("My local draft")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Use external version" }));
    await waitFor(() => {
      expect(screen.queryByText("Review conflict: Overview external")).not.toBeInTheDocument();
    });
    expect(loadPendingConflicts(workspaceResponse.workspacePath)).toEqual({});
  });
});
