import { ThemeProvider } from "./lib/theme";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetWailsBindings, stubWailsBindings } from "./test/wailsRuntime";
import type { DocumentResponse } from "./types";

// The real editor (Editor.js) needs layout/selection APIs jsdom lacks, so
// app-level suites substitute the shared mock that renders markdown to HTML,
// handles Flow reference/date link clicks, and implements getMarkdown().
vi.mock("./components/editor/RichTextEditor", () => import("./test/editorMock"));

vi.mock("@xyflow/react", async () => {
  const React = await import("react");

  function rectanglesIntersect(
    left: { x: number; y: number; width: number; height: number },
    right: { x: number; y: number; width: number; height: number },
  ): boolean {
    return left.x < right.x + right.width
      && left.x + left.width > right.x
      && left.y < right.y + right.height
      && left.y + left.height > right.y;
  }

  return {
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    ReactFlow: ({ nodes, onInit, onNodeClick, onNodeDoubleClick, onNodeDragStop, onPaneClick, onMoveEnd }: any) => {
      const nodesRef = React.useRef(nodes);

      React.useEffect(() => {
        nodesRef.current = nodes;
      }, [nodes]);

      React.useEffect(() => {
        onInit?.({
          toObject: () => ({ nodes: nodesRef.current }),
          getNode: (id: string) => nodesRef.current.find((node: any) => node.id === id),
          getIntersectingNodes: (candidate: any) => {
            const width = candidate.width ?? 0;
            const height = candidate.height ?? 0;
            const position = candidate.position ?? { x: 0, y: 0 };

            return nodesRef.current.filter((node: any) => {
              if (node.id === candidate.id) {
                return false;
              }

              return rectanglesIntersect(
                { x: position.x, y: position.y, width, height },
                {
                  x: node.position.x,
                  y: node.position.y,
                  width: node.width ?? 0,
                  height: node.height ?? 0,
                },
              );
            });
          },
        });
      }, [onInit]);

      return (
        <div data-testid="react-flow-mock">
          {nodes.map((node: any) => (
            <div key={node.id} data-testid={`flow-node-${node.id}`}>
              <span>{node.data.title}</span>
              <button type="button" onClick={() => onNodeClick?.({}, node)}>
                Select {node.id}
              </button>
              <button type="button" onDoubleClick={() => onNodeDoubleClick?.({}, node)}>
                Open {node.id}
              </button>
              <button
                type="button"
                onClick={() =>
                  onNodeDragStop?.({}, {
                    ...node,
                    position: { x: 446, y: 200 },
                  })
                }
              >
                Drag stop {node.id}
              </button>
            </div>
          ))}
          <button type="button" onClick={() => onPaneClick?.()}>
            Clear selection
          </button>
          <button type="button" onClick={() => onMoveEnd?.()}>
            Move end
          </button>
        </div>
      );
    },
    Background: () => <div data-testid="flow-background" />,
    Controls: () => <div data-testid="flow-controls" />,
    useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
    applyNodeChanges: (_changes: unknown, nodes: unknown) => nodes,
    getSmoothStepPath: () => ["M0 0", 0, 0],
    MarkerType: { ArrowClosed: "arrowclosed" },
    Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
  };
});

import { App } from "./App";

type MockResponseOptions = {
  status?: number;
};

type MockFetchHandler = (url: string, init?: RequestInit) => unknown | Promise<unknown>;

const workspaceResponse = {
  scope: "local",
  workspacePath: "/tmp/flow-workspace",
  flowPath: "/tmp/flow-workspace/.flow",
  configPath: "/tmp/flow-workspace/.flow/config/config.toml",
  indexPath: "/tmp/flow-workspace/.flow/config/flow.index",
  homePath: "data/home.md",
  guiPort: 4812,
  appearance: "system" as const,
  panelWidths: { leftRatio: 0.31, rightRatio: 0.22 },
  appVersion: "0.4.0-dev",
  licenseText: "Apache License 2.0",
  copyrightText: "Copyright (c) Flow contributors",
};

const homeResponse = {
  id: "home",
  type: "home",
  title: "Home",
  description: "",
  path: "data/home.md",
  body: "# Home\n",
};

const emptyGraphLists = {
  notes: { type: "note", availableGraphs: [], graphItems: {} },
  tasks: { type: "task", availableGraphs: [], graphItems: {} },
  commands: { type: "command", availableGraphs: [], graphItems: {} },
};

const graphTreeResponse = {
  home: homeResponse,
  graphs: [
    {
      graphPath: "execution",
      displayName: "Execution",
      directCount: 1,
      totalCount: 1,
      hasChildren: false,
      countLabel: "1 direct / 1 total",
      files: [
        {
          id: "note-1",
          type: "note",
          title: "Overview",
          path: "data/graphs/execution/overview.md",
          fileName: "overview.md",
        },
      ],
    },
  ],
};

function noteGraphs(...paths: string[]) {
  return {
    type: "note",
    availableGraphs: paths,
    graphItems: Object.fromEntries(paths.map((p) => [p, []])),
  };
}

function jsonResponse(body: unknown, options?: MockResponseOptions): Response {
  return new Response(JSON.stringify(body), {
    status: options?.status ?? 200,
    headers: { "Content-Type": "application/json" },
  });
}

function installFetchMock(handler: MockFetchHandler) {
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (url === "/api/calendar-documents") {
      return jsonResponse([]);
    }

    try {
      const result = await handler(url, init);

      if (result instanceof Response) {
        return result;
      }

      return jsonResponse(result);
    } catch (error) {
      if (url.startsWith("/api/document-snapshots") && error instanceof Error && error.message.startsWith("Unhandled request:")) {
        return jsonResponse([]);
      }
      throw error;
    }
  });

  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function createDeferredValue<T>() {
  let resolve: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });

  return {
    promise,
    resolve(value: T) {
      resolve?.(value);
    },
  };
}

function getRequestBody(fetchMock: ReturnType<typeof vi.fn>, path: string, method: string): Record<string, unknown> {
  const call = fetchMock.mock.calls.find(([url, init]) => {
    const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
    return requestURL === path && (init?.method ?? "GET") === method;
  });

  if (call === undefined) {
    throw new Error(`missing ${method} ${path} request`);
  }

  const body = call[1]?.body;
  if (typeof body !== "string") {
    throw new Error(`expected string body for ${method} ${path}`);
  }

  return JSON.parse(body) as Record<string, unknown>;
}

async function findSidebarTreeButton(label: string, kind: "graph" | "file" = "graph"): Promise<HTMLElement> {
  // Scope to the sidebar so canvas labels (component frames) that repeat a
  // graph name cannot make this lookup ambiguous.
  const sidebar = document.querySelector('[data-sidebar="sidebar"]');
  const scope = sidebar instanceof HTMLElement ? within(sidebar) : screen;
  const button = (await scope.findByText(label)).closest('[data-sidebar="menu-sub-button"]');
  if (!(button instanceof HTMLElement)) {
    throw new Error(`missing ${label} ${kind} button`);
  }

  return button;
}

function getSidebarTreeButton(label: string, kind: "graph" | "file" = "graph"): HTMLElement {
  const button = screen.getByText(label).closest('[data-sidebar="menu-sub-button"]');
  if (!(button instanceof HTMLElement)) {
    throw new Error(`missing ${label} ${kind} button`);
  }

  return button;
}

async function expandSidebarGraph(graphLabel: string): Promise<void> {
  const sidebar = document.querySelector('[data-sidebar="sidebar"]');
  if (!(sidebar instanceof HTMLElement)) return;
  const row = within(sidebar).getByText(graphLabel).closest("li");
  if (!row) return;
  const expandBtn = row.querySelector('button[aria-label="Expand"]');
  if (expandBtn instanceof HTMLElement) {
    await userEvent.click(expandBtn);
  }
}


/** The focused panel's title input — multiple panels are editable at once. */
function activeTitleInput(thread: HTMLElement): HTMLElement {
  const active = within(thread).getByLabelText(/^Active thread document /);
  return within(active).getByLabelText("Document title");
}

describe("App graph canvas flows", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(1_717_171_717_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    resetWailsBindings();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("opens graph documents as thread roots in the center view and persists the full drag-end arrangement", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow-up",
          description: "Follow-up notes",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 480, y: 220 },
          positionPersisted: false,
        },
      ],
      edges: [
        {
          id: "link:note-2:note-1",
          source: "note-2",
          target: "note-1",
          kind: "link",
          context: "captures follow-up work",
        },
      ],
    };
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }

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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return documentResponse;
      }

      if (url === "/api/graph-layout" && init?.method === "PUT") {
        return {
          graph: "execution",
          positions: [
            { documentId: "note-1", x: 446, y: 200 },
            { documentId: "note-2", x: 12, y: 12 },
          ],
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = await findSidebarTreeButton("Execution");
    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    await user.click(screen.getByRole("button", { name: "Drag stop note-1" }));

    await waitFor(() => {
      const requestBody = getRequestBody(fetchMock, "/api/graph-layout", "PUT") as {
        graph: string;
        positions: Array<{ documentId: string; x: number; y: number }>;
      };

      expect(requestBody.graph).toBe("execution");
      const noteOnePosition = requestBody.positions.find((position) => position.documentId === "note-1");
      expect(noteOnePosition).toBeDefined();
      expect(typeof noteOnePosition?.x).toBe("number");
      expect(typeof noteOnePosition?.y).toBe("number");
    });

    await user.dblClick(screen.getByRole("button", { name: "Open note-1" }));
    const documentLayout = await screen.findByLabelText("Document content layout");
    expect(within(documentLayout).getByText("Overview body")).toBeInTheDocument();
    expect(screen.queryByLabelText("Graph node document")).not.toBeInTheDocument();

    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    const currentCrumb = breadcrumb.querySelector('[aria-current="page"]');
    expect(currentCrumb).toHaveTextContent("overview.md");
    expect(within(breadcrumb).queryByText("Overview")).not.toBeInTheDocument();
  });

  it("opens the command palette and quick switcher from the keyboard", async () => {
    installFetchMock((url, init) => {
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
      if (url === "/api/search?q=overview&limit=20") {
        return [
          {
            id: "note-1",
            type: "note",
            graph: "execution",
            title: "Overview",
            description: "Execution overview",
            path: "data/graphs/execution/overview.md",
            featureSlug: "execution",
            snippet: "Overview body",
          },
        ];
      }
      if (url === "/api/documents/note-1") {
        return {
          id: "note-1",
          type: "note",
          featureSlug: "execution",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          tags: [],
          body: "Overview body\n",
          links: [],
          relatedNoteIds: [],
        };
      }
      if (url === "/api/graph-layout" && init?.method === "PUT") {
        return { graph: "execution", positions: [] };
      }
      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    render(<ThemeProvider><App /></ThemeProvider>);
    await screen.findByText("Content");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const commandInput = await screen.findByPlaceholderText("Search actions…");
    fireEvent.change(commandInput, { target: { value: "quick capture" } });
    expect(screen.getByRole("option", { name: /Quick capture/ })).toBeInTheDocument();

    fireEvent.keyDown(commandInput, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Search actions…")).not.toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: "o", ctrlKey: true });
    const searchInput = await screen.findByPlaceholderText("Search documents and graphs…");
    fireEvent.change(searchInput, { target: { value: "overview" } });

    const result = await screen.findByRole("option", { name: /Overview/ });
    fireEvent.click(result);

    const documentLayout = await screen.findByLabelText("Document content layout");
    expect(within(documentLayout).getByText("Overview body")).toBeInTheDocument();
  });

  it("toggles between horizontal and user-adjusted canvas layouts", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow-up",
          description: "Follow-up notes",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 480, y: 220 },
          positionPersisted: false,
        },
      ],
      edges: [
        {
          id: "link:note-1:note-2",
          source: "note-1",
          target: "note-2",
          kind: "link",
          context: "tracks follow-up",
        },
      ],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }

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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/graph-layout" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { graph: string; positions: Array<{ documentId: string; x: number; y: number }> };
        return {
          graph: body.graph,
          positions: body.positions,
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    const horizontalToggle = screen.getByRole("button", { name: "Switch to horizontal layout" });
    expect(horizontalToggle).toHaveAttribute("aria-pressed", "false");

    await user.click(horizontalToggle);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Switch to timeline layout" })).toHaveAttribute("aria-pressed", "true");
    });

    await user.click(screen.getByRole("button", { name: "Switch to timeline layout" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Switch to calendar layout" })).toHaveAttribute("aria-pressed", "true");
    });

    await user.click(screen.getByRole("button", { name: "Switch to calendar layout" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Switch to user-adjusted layout" })).toHaveAttribute("aria-pressed", "true");
    });

    await user.click(screen.getByRole("button", { name: "Switch to user-adjusted layout" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Switch to horizontal layout" })).toHaveAttribute("aria-pressed", "false");
    });

    const layoutWriteCalls = fetchMock.mock.calls.filter(([url, init]) => {
      const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      return requestURL === "/api/graph-layout" && (init?.method ?? "GET") === "PUT";
    });
    expect(layoutWriteCalls).toHaveLength(0);
  });

  it("searches graph canvas nodes by title", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow-up",
          description: "Follow-up notes",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 480, y: 220 },
          positionPersisted: false,
        },
        {
          id: "note-3",
          type: "note",
          graph: "execution",
          title: "Follow-on",
          description: "Follow-on notes",
          path: "data/graphs/execution/follow-on.md",
          featureSlug: "execution",
          position: { x: 720, y: 260 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    const searchInput = screen.getByRole("searchbox", { name: "Search graph nodes" });
    await user.type(searchInput, "follow");
    await user.click(screen.getByRole("button", { name: "Next matching node" }));

    await waitFor(() => {
      expect(document.querySelector('[data-nodeid="note-2"] .graph-canvas-node-selected')).not.toBeNull();
    });

    await user.click(searchInput);
    await user.keyboard("{ArrowDown}");

    await waitFor(() => {
      expect(document.querySelector('[data-nodeid="note-3"] .graph-canvas-node-selected')).not.toBeNull();
    });

    await user.keyboard("{ArrowUp}");

    await waitFor(() => {
      expect(document.querySelector('[data-nodeid="note-2"] .graph-canvas-node-selected')).not.toBeNull();
    });
  });

  it("opens an inline edge toolbar and saves relationship tags/context metadata", async () => {
    let edgeContext = "tracks follow-up";
    let edgeRelationships = ["depends_on"];

    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow-up",
          description: "Follow-up notes",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 480, y: 220 },
          positionPersisted: false,
        },
      ],
      edges: [
        {
          id: "link:note-1:note-2",
          source: "note-1",
          target: "note-2",
          kind: "link",
          context: edgeContext,
          relationships: edgeRelationships,
        },
      ],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }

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

      if (url === "/api/graph-canvas?graph=execution") {
        return {
          ...graphCanvasResponse,
          edges: [
            {
              ...graphCanvasResponse.edges[0],
              context: edgeContext,
              relationships: edgeRelationships,
            },
          ],
        };
      }

      if (url === "/api/links" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { context: string; relationships: string[] };
        edgeContext = body.context;
        edgeRelationships = body.relationships;

        return {
          id: "note-1",
          type: "note",
          featureSlug: "execution",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          body: "Overview body\n",
          links: [{ node: "note-2", context: edgeContext, relationships: edgeRelationships }],
          relatedNoteIds: [],
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    const edgeHitArea = document.querySelector('path[pointer-events="stroke"]');
    if (edgeHitArea === null) {
      throw new Error("missing edge hit area");
    }

    fireEvent.click(edgeHitArea);

    await screen.findByLabelText("Add relationship tag");
    const addRelationshipTagInput = screen.getByLabelText("Add relationship tag");
    const contextInput = screen.getByLabelText("Edge context");
    await user.clear(addRelationshipTagInput);
    await user.type(addRelationshipTagInput, "blocks");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await user.clear(contextInput);
    await user.type(contextInput, "runtime dependency");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/links",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            fromId: "note-1",
            toId: "note-2",
            context: "runtime dependency",
            relationships: ["depends_on", "blocks"],
          }),
        }),
      );
    });

    await user.click(screen.getByRole("button", { name: "Clear selection" }));
    await waitFor(() => {
      expect(screen.queryByLabelText("Add relationship tag")).toBeNull();
    });
  });

  it("persists viewport on move end through graph-layout API", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/graph-layout" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { graph: string; viewport?: { x: number; y: number; zoom: number }; positions: Array<unknown> };
        return {
          graph: body.graph,
          positions: body.positions,
          viewport: body.viewport,
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    await user.click(screen.getByRole("button", { name: "Move end" }));

    await waitFor(() => {
      const body = getRequestBody(fetchMock, "/api/graph-layout", "PUT");
      expect(body.graph).toBe("execution");
      expect(body.positions).toEqual([]);
      expect(body.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
    });
  });

  it("keeps node coordinates independent per graph canvas", async () => {
    const parentCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution", "execution/empty"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution/empty",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/empty/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: true,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow-up",
          description: "Follow-up notes",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 480, y: 220 },
          positionPersisted: true,
        },
      ],
      edges: [],
    };
    const childCanvasResponse = {
      selectedGraph: "execution/empty",
      availableGraphs: ["execution", "execution/empty"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution/empty",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/empty/overview.md",
          featureSlug: "execution",
          position: { x: 300, y: 400 },
          positionPersisted: true,
        },
      ],
      edges: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return {
          home: homeResponse,
          graphs: [
            {
              graphPath: "execution",
              displayName: "Execution",
              directCount: 1,
              totalCount: 2,
              hasChildren: true,
              countLabel: "1 direct / 2 total",
              files: [
                {
                  id: "note-2",
                  type: "note",
                  title: "Follow-up",
                  path: "data/graphs/execution/follow-up.md",
                  fileName: "follow-up.md",
                },
              ],
            },
            {
              graphPath: "execution/empty",
              displayName: "Empty",
              directCount: 1,
              totalCount: 1,
              hasChildren: false,
              countLabel: "1 direct / 1 total",
              files: [
                {
                  id: "note-1",
                  type: "note",
                  title: "Overview",
                  path: "data/graphs/execution/empty/overview.md",
                  fileName: "overview.md",
                },
              ],
            },
          ],
        };
      }

      if (url === "/api/graphs/note") {
        return noteGraphs("execution", "execution/empty");
      }

      if (url === "/api/graphs/task") {
        return emptyGraphLists.tasks;
      }

      if (url === "/api/graphs/command") {
        return emptyGraphLists.commands;
      }

      if (url === "/api/graph-canvas?graph=execution") {
        return parentCanvasResponse;
      }

      if (url === "/api/graph-canvas?graph=execution%2Fempty") {
        return childCanvasResponse;
      }

      if (url === "/api/graph-layout" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as {
          graph: string;
          positions: Array<{ documentId: string; x: number; y: number }>;
          viewport?: { x: number; y: number; zoom: number };
        };
        return {
          graph: body.graph,
          positions: body.positions,
          viewport: body.viewport,
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await expandSidebarGraph("Execution");

    const executionButton = await findSidebarTreeButton("Execution");
    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-2");

    const emptyButton = await findSidebarTreeButton("Empty");
    await user.click(emptyButton);
    // Selecting a graph awaits the live editor flush before it swaps surfaces,
    // so the child canvas lands a microtask later. note-1 exists on both
    // canvases, so wait for the parent-only node to disappear instead of
    // clicking a node on the outgoing render.
    await waitFor(() => {
      expect(screen.queryByTestId("flow-node-note-2")).not.toBeInTheDocument();
    });
    await screen.findByTestId("flow-node-note-1");

    await user.click(screen.getByRole("button", { name: "Drag stop note-1" }));

    await waitFor(() => {
      const body = getRequestBody(fetchMock, "/api/graph-layout", "PUT") as {
        graph: string;
        positions: Array<{ documentId: string; x: number; y: number }>;
      };
      expect(body.graph).toBe("execution/empty");
      expect(body.positions.find((position) => position.documentId === "note-1")).toBeDefined();
    });

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-2");

    await user.click(screen.getByRole("button", { name: "Drag stop note-2" }));

    await waitFor(() => {
      const layoutCalls = fetchMock.mock.calls
        .filter(([url, init]) => url === "/api/graph-layout" && (init?.method ?? "GET") === "PUT")
        .map(([url, init]) => JSON.parse(String((init as RequestInit).body)) as {
          graph: string;
          positions: Array<{ documentId: string; x: number; y: number }>;
        });
      expect(layoutCalls).toHaveLength(2);
      expect(layoutCalls[0].graph).toBe("execution/empty");
      expect(layoutCalls[1].graph).toBe("execution");
      const noteOnePosition = layoutCalls[1].positions.find((position) => position.documentId === "note-1");
      expect(noteOnePosition).toBeDefined();
      expect(noteOnePosition?.x).toBe(140);
      expect(noteOnePosition?.y).toBe(120);
    });
  });

  it("renders dotted reference edges and circular cross-graph reference targets on the canvas", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution", "release"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-3",
          type: "note",
          shape: "circle",
          graph: "release",
          title: "Launch",
          description: "",
          path: "data/graphs/release/launch.md",
          featureSlug: "release",
          position: { x: 460, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [
        {
          id: "reference:note-1:note-3",
          source: "note-1",
          target: "note-3",
          kind: "reference",
          context: "release > Launch",
        },
      ],
    };
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }

        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/graphs/note") {
        return noteGraphs("execution", "release");
      }

      if (url === "/api/graphs/task") {
        return emptyGraphLists.tasks;
      }

      if (url === "/api/graphs/command") {
        return emptyGraphLists.commands;
      }

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const executionButton = await findSidebarTreeButton("Execution");
    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    expect(document.querySelector('[data-nodeid="note-3"] .graph-canvas-node-circle')).not.toBeNull();
    expect(document.querySelector('.graph-canvas-overlay svg path[stroke-dasharray="6 4"]')).not.toBeNull();
  });

  it("follows inline references by appending and replacing thread panels", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow-up",
          description: "Follow-up notes",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 480, y: 220 },
          positionPersisted: false,
        },
        {
          id: "note-3",
          type: "note",
          graph: "execution",
          title: "Third note",
          description: "Third node",
          path: "data/graphs/execution/third-note.md",
          featureSlug: "execution",
          position: { x: 720, y: 320 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };
    const noteOneResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "See [[note-2]] and [[note-3]]\n",
      links: [],
      relatedNoteIds: [],
      inlineReferences: [
        {
          token: "[[note-2]]",
          raw: "note-2",
          targetId: "note-2",
          targetType: "note",
          targetGraph: "execution",
          targetTitle: "Follow-up",
          targetPath: "data/graphs/execution/follow-up.md",
          targetBreadcrumb: "execution > Follow-up",
        },
        {
          token: "[[note-3]]",
          raw: "note-3",
          targetId: "note-3",
          targetType: "note",
          targetGraph: "execution",
          targetTitle: "Third note",
          targetPath: "data/graphs/execution/third-note.md",
          targetBreadcrumb: "execution > Third note",
        },
      ],
    };
    const noteTwoResponse = {
      id: "note-2",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Follow-up",
      description: "Follow-up notes",
      path: "data/graphs/execution/follow-up.md",
      tags: [],
      body: "# Follow-up heading\n\nFollow up body\n",
      links: [],
      relatedNoteIds: [],
      inlineReferences: [],
    };
    const noteThreeResponse = {
      id: "note-3",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Third note",
      description: "Third node",
      path: "data/graphs/execution/third-note.md",
      tags: [],
      body: "Third body\n",
      links: [],
      relatedNoteIds: [],
      inlineReferences: [],
    };

    installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }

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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return noteOneResponse;
      }

      if (url === "/api/documents/note-2") {
        return noteTwoResponse;
      }

      if (url === "/api/documents/note-3") {
        return noteThreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");
    await user.dblClick(screen.getByRole("button", { name: "Open note-1" }));

    const thread = await screen.findByLabelText("Document thread");
    await waitFor(() => {
      expect(within(thread).getByLabelText("Document title")).toHaveValue("Overview");
    });
    expect(within(thread).queryByText("[[note-2]]")).not.toBeInTheDocument();

    const referenceLink = within(thread).getByRole("link", { name: "Follow-up" });
    await user.click(referenceLink);

    await waitFor(() => {
      expect(activeTitleInput(thread)).toHaveValue("Follow-up");
    });
        const inactiveOverview = within(thread).getByLabelText("Thread document Overview");
    expect(within(inactiveOverview).getByLabelText("Document title")).toHaveValue("Overview");
    expect(await within(thread).findByText("Follow up body")).toBeInTheDocument();
    const sidebarTOC = await screen.findByTestId("sidebar-toc-view");
    expect(await within(sidebarTOC).findByRole("button", { name: "Follow-up heading" })).toBeInTheDocument();

    const replacementLink = within(thread).getByRole("link", { name: "Third note" });
    fireEvent.click(replacementLink);

    await waitFor(() => {
      expect(within(thread).getByRole("button", { name: "Close thread from Third note" })).toBeInTheDocument();
    }, { timeout: 3000 });
    const activeThirdPanel = within(thread).getByLabelText("Active thread document Third note");
    expect(within(activeThirdPanel).getByLabelText("Document title")).toHaveValue("Third note");
    expect(within(thread).queryByText("Follow up body")).not.toBeInTheDocument();
    expect(await within(thread).findByText("Third body")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close thread from Third note" }));

    await waitFor(() => {
      expect(within(thread).getByLabelText("Document title")).toHaveValue("Overview");
    });
    expect(within(thread).queryByText("Third body")).not.toBeInTheDocument();
  });

  it("shows a loading tail instead of stale content while following a delayed thread reference", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 240, y: 140 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    const noteOneResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "See [[note-3]]\n",
      links: [],
      relatedNoteIds: [],
      inlineReferences: [
        {
          token: "[[note-3]]",
          raw: "note-3",
          targetId: "note-3",
          targetType: "note",
          targetGraph: "execution",
          targetTitle: "Third note",
          targetPath: "data/graphs/execution/third-note.md",
          targetBreadcrumb: "execution > Third note",
        },
      ],
    };
    const noteThreeResponse = {
      id: "note-3",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Third note",
      description: "Third node",
      path: "data/graphs/execution/third-note.md",
      tags: [],
      body: "Third body\n",
      links: [],
      relatedNoteIds: [],
      inlineReferences: [],
    };
    const delayedNoteThree = createDeferredValue<typeof noteThreeResponse>();

    installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          return workspaceResponse;
        }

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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return noteOneResponse;
      }

      if (url === "/api/documents/note-3") {
        return delayedNoteThree.promise;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const executionButton = await findSidebarTreeButton("Execution");
    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");
    await user.dblClick(screen.getByRole("button", { name: "Open note-1" }));

    const thread = await screen.findByLabelText("Document thread");
    await waitFor(() => {
      expect(within(thread).getByLabelText("Document title")).toHaveValue("Overview");
    });
    await user.click(await within(thread).findByRole("link", { name: "Third note" }));

    expect(await within(thread).findByTestId("thread-panel-skeleton")).toBeInTheDocument();

    delayedNoteThree.resolve(noteThreeResponse);

    await waitFor(() => {
      expect(activeTitleInput(thread)).toHaveValue("Third note");
    });
    expect(within(thread).queryByText("Loading document content.")).not.toBeInTheDocument();
    expect(await within(thread).findByText("Third body")).toBeInTheDocument();
  });

  it("lets an earlier thread panel become the active editor and save its edits", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 240, y: 140 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    const noteOneResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "See [[note-2]]\n",
      links: [],
      relatedNoteIds: [],
      inlineReferences: [
        {
          token: "[[note-2]]",
          raw: "note-2",
          targetId: "note-2",
          targetType: "note",
          targetGraph: "execution",
          targetTitle: "Follow-up",
          targetPath: "data/graphs/execution/follow-up.md",
          targetBreadcrumb: "execution > Follow-up",
        },
      ],
    };

    const noteTwoResponse = {
      id: "note-2",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Follow-up",
      description: "Follow up thread",
      path: "data/graphs/execution/follow-up.md",
      tags: [],
      body: "Follow up body\n",
      links: [],
      relatedNoteIds: [],
      inlineReferences: [],
    };

    const updatedNoteOneResponse = {
      ...noteOneResponse,
      title: "Overview revised",
    };

    const fetchMock = installFetchMock((url, init) => {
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        if ((init?.method ?? "GET") === "PUT") {
          return updatedNoteOneResponse;
        }

        return noteOneResponse;
      }

      if (url === "/api/documents/note-2") {
        return noteTwoResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");
    await user.dblClick(screen.getByRole("button", { name: "Open note-1" }));

    const thread = await screen.findByLabelText("Document thread");
    await waitFor(() => {
      expect(within(thread).getByLabelText("Document title")).toHaveValue("Overview");
    });

    await user.click(within(thread).getByRole("link", { name: "Follow-up" }));

    await waitFor(() => {
      expect(activeTitleInput(thread)).toHaveValue("Follow-up");
    });

    await user.click(screen.getByLabelText("Thread document Overview"));

    await waitFor(() => {
      expect(activeTitleInput(thread)).toHaveValue("Overview");
    });

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.change(activeTitleInput(thread), { target: { value: "Overview revised" } });
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toMatchObject({
      title: "Overview revised",
    });
    expect(activeTitleInput(thread)).toHaveValue("Overview revised");
  });

  it("does not reload the shell during document autosave while editing", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const updatedDocumentResponse = {
      ...documentResponse,
      title: "Overview updated",
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        if ((init?.method ?? "GET") === "PUT") {
          return updatedDocumentResponse;
        }

        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const titleInput = await screen.findByRole("textbox", { name: "Document title" });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview updated" } });
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/documents/note-1",
      expect.objectContaining({
        method: "PUT",
      }),
    );

    const workspaceRequests = fetchMock.mock.calls.filter(([url, init]) => {
      const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      return requestURL === "/api/workspace" && (init?.method ?? "GET") === "GET";
    });
    const graphRequests = fetchMock.mock.calls.filter(([url, init]) => {
      const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
      return requestURL === "/api/graphs" && (init?.method ?? "GET") === "GET";
    });

    expect(workspaceRequests).toHaveLength(1);
    expect(graphRequests).toHaveLength(1);
    expect(titleInput).toHaveValue("Overview updated");
  });

  it("keeps the local draft and queues a conflict when a save is rejected as stale-base", async () => {
    // The copy the editor holds, as the API handed it over: updatedAt and
    // revision are the base every save declares.
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
      updatedAt: "2026-09-27T21:09:33Z",
      revision: 1,
    };

    // What another writer committed in the meantime: the save is refused.
    const committedElsewhere = {
      ...documentResponse,
      title: "Overview changed elsewhere",
      updatedAt: "2026-09-27T21:10:12Z",
      revision: 2,
    };

    let saveRejected = false;
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url.startsWith("/api/document-snapshots")) {
        return jsonResponse([{ id: "note-1", exists: true, revision: 1, updatedAt: documentResponse.updatedAt }]);
      }

      if (url === "/api/home") {
        return homeResponse;
      }

      if (url === "/api/documents/note-1") {
        if ((init?.method ?? "GET") === "PUT") {
          saveRejected = true;
          return jsonResponse(
            {
              error:
                "document conflict: note-1 was updated at 2026-09-27T21:10:12Z after your 2026-09-27T21:09:33Z snapshot; reload and retry",
            },
            { status: 409 },
          );
        }

        return saveRejected ? committedElsewhere : documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const titleInput = await screen.findByRole("textbox", { name: "Document title" });
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview updated" } });
      await vi.advanceTimersByTimeAsync(800);
    });
    vi.useRealTimers();

    // The save declared the version it was based on, which is what makes the
    // store able to reject it instead of silently reverting the newer commit.
    expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toMatchObject({
      title: "Overview updated",
      baseUpdatedAt: "2026-09-27T21:09:33Z",
      baseRevision: 1,
    });

    // The rejection is surfaced, the local draft is kept, and autosave is paused
    // until the user chooses which version to keep.
    expect(await screen.findByText(/changed by another writer/)).toBeInTheDocument();
    expect(await screen.findByText("Review conflict: Overview changed elsewhere")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep my version" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview updated");

    await user.type(screen.getByRole("textbox", { name: "Document title" }), " more");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const savedBodies = fetchMock.mock.calls
      .filter(([url, init]) => {
        const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
        return requestURL === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT";
      });
    expect(savedBodies).toHaveLength(1);
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview updated more");
  });

  it("persists the first edit after an idle gap immediately instead of waiting for the debounce", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const updatedDocumentResponse = {
      ...documentResponse,
      title: "Overview updated",
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        if ((init?.method ?? "GET") === "PUT") {
          return updatedDocumentResponse;
        }

        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const titleInput = await screen.findByRole("textbox", { name: "Document title" });

    // Move the fake clock more than the max autosave gap past the last save
    // (mount time), then make one edit with NO debounce advance: the save must
    // fire immediately, bounding the unsaved window during continuous typing.
    vi.useFakeTimers();
    vi.setSystemTime(1_717_171_717_000 + 10_000);
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview updated" } });
    });

    expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toMatchObject({
      title: "Overview updated",
    });
  });

  it("autosaves rich-text body content through the Wails UpdateDocument binding", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const updatedDocumentResponse = {
      ...documentResponse,
      body: "Updated rich-text body\n",
    };

    const wailsUpdate = vi.fn(async (_request: { documentID: string; patch: Record<string, unknown> }) => updatedDocumentResponse);
    stubWailsBindings({ UpdateDocument: wailsUpdate });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);
    const bodyEditor = await screen.findByLabelText("Document body editor");
    if (!(bodyEditor instanceof HTMLElement)) {
      throw new Error("missing document body editor");
    }
    const editorContent = bodyEditor;
    if (editorContent === null) {
      throw new Error("missing editable rich-text surface");
    }

    vi.useFakeTimers();
    vi.setSystemTime(1_717_171_717_000);
    await act(async () => {
      editorContent.textContent = "Updated rich-text body";
      fireEvent.input(editorContent);
      await vi.advanceTimersByTimeAsync(800);
    });

    expect(wailsUpdate).toHaveBeenCalled();
    expect(wailsUpdate.mock.calls[0][0]).toMatchObject({
      documentID: "note-1",
      patch: expect.objectContaining({ body: "Updated rich-text body\n" }),
    });

    const httpPut = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents/note-1" && (requestInit?.method ?? "GET") === "PUT";
    });
    expect(httpPut).toBe(false);
  });

  it("autosaves through the Wails UpdateDocument binding when running inside the desktop app", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const updatedDocumentResponse = {
      ...documentResponse,
      title: "Overview updated",
    };

    const wailsUpdate = vi.fn(async (_request: { documentID: string; patch: Record<string, unknown> }) => updatedDocumentResponse);
    stubWailsBindings({ UpdateDocument: wailsUpdate });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const titleInput = await screen.findByRole("textbox", { name: "Document title" });

    // Same idle-gap trigger as the HTTP autosave test: move the fake clock
    // past the max autosave gap so the first edit saves immediately.
    vi.useFakeTimers();
    vi.setSystemTime(1_717_171_717_000 + 10_000);
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview updated" } });
    });

    expect(wailsUpdate).toHaveBeenCalled();
    const callArgs = wailsUpdate.mock.calls[0][0];
    expect(callArgs.documentID).toBe("note-1");
    expect(callArgs.patch).toMatchObject({ title: "Overview updated" });
    expect(callArgs.patch.body).toContain("Overview body");

    // Autosaves never hit the HTTP PUT endpoint in the desktop app.
    const httpPut = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents/note-1" && (requestInit?.method ?? "GET") === "PUT";
    });
    expect(httpPut).toBe(false);
  });

  it("keeps the unload flush on HTTP with keepalive even when the Wails binding is present", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const wailsUpdate = vi.fn(async () => documentResponse);
    stubWailsBindings({ UpdateDocument: wailsUpdate });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const titleInput = await screen.findByRole("textbox", { name: "Document title" });

    // Edit with a pending debounce save, then fire the page-hide flush before
    // the debounce elapses.
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview updated" } });
    });
    await act(async () => {
      fireEvent(window, new Event("pagehide"));
    });

    // The flush dispatches a keepalive fetch — a Go-JS binding call cannot
    // survive page teardown, so this path deliberately stays on HTTP.
    const keepalivePut = fetchMock.mock.calls.find(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents/note-1" && (requestInit?.method ?? "GET") === "PUT";
    });
    expect(keepalivePut).toBeDefined();
    expect(keepalivePut?.[1]?.keepalive).toBe(true);
    expect(wailsUpdate).not.toHaveBeenCalled();
  });

  it("does not dispatch a save when the editor re-emits unchanged content", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        if ((init?.method ?? "GET") === "PUT") {
          return { ...documentResponse, title: "Overview updated" };
        }

        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const countDocumentPuts = (): number => fetchMock.mock.calls.filter(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents/note-1" && (requestInit?.method ?? "GET") === "PUT";
    }).length;

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);
    const bodyEditor = await screen.findByLabelText("Document body editor");

    vi.useFakeTimers();

    // The user types into the editor and undoes it before the debounce fires:
    // the emit chain schedules a save, but the payload ends up identical to
    // the stored document, so no request may be dispatched. (A bare same-text
    // input event never reaches React's contenteditable change tracking, so
    // the away-and-back flow is what exercises the save path.)
    await act(async () => {
      bodyEditor.textContent = "Temporarily edited";
      fireEvent.input(bodyEditor);
      bodyEditor.textContent = "Overview body";
      fireEvent.input(bodyEditor);
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(countDocumentPuts()).toBe(0);

    // Control: a real edit in the same setup still saves — the gate must never
    // swallow a genuine change.
    await act(async () => {
      bodyEditor.textContent = "Edited body";
      fireEvent.input(bodyEditor);
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(countDocumentPuts()).toBe(1);
    expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toMatchObject({
      body: "Edited body\n",
    });
  });

  it("does not dispatch a save when a field is re-set to its stored value", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        if ((init?.method ?? "GET") === "PUT") {
          return { ...documentResponse, title: "Overview updated" };
        }

        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const countDocumentPuts = (): number => fetchMock.mock.calls.filter(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents/note-1" && (requestInit?.method ?? "GET") === "PUT";
    }).length;

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);
    const titleInput = await screen.findByRole("textbox", { name: "Document title" });

    vi.useFakeTimers();

    // Setting a controlled field away from the value the server holds and back
    // again schedules autosaves whose final payload is identical — none may
    // fire. (A bare same-value change event is deduplicated by React's value
    // tracker and never reaches the app, so the away-and-back flow is what
    // exercises the save path.)
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview tmp" } });
      fireEvent.change(titleInput, { target: { value: "Overview" } });
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(countDocumentPuts()).toBe(0);

    // Control: an actual change still saves.
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview updated" } });
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(countDocumentPuts()).toBe(1);
    expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toMatchObject({
      title: "Overview updated",
    });
  });

  it("does not save Home when the editor re-emits unchanged content", async () => {
    // A single-paragraph body round-trips through the mock editor's text
    // extraction (headings would not: textContent drops the markup), so an
    // input without edits serializes to exactly the stored body.
    const homeGraphTreeResponse = {
      ...graphTreeResponse,
      home: { ...graphTreeResponse.home, body: "Hello home\n" },
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return homeGraphTreeResponse;
      }

      if (url === "/api/home") {
        if ((init?.method ?? "GET") === "PUT") {
          return { ...homeGraphTreeResponse.home, body: "Edited home body\n" };
        }

        return homeGraphTreeResponse.home;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const countHomePuts = (): number => fetchMock.mock.calls.filter(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/home" && (requestInit?.method ?? "GET") === "PUT";
    }).length;

    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    const homeEditor = await screen.findByLabelText("Home body editor");

    vi.useFakeTimers();

    // An input that serializes to the stored home body: scheduled, identical,
    // no dispatch.
    await act(async () => {
      fireEvent.input(homeEditor);
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(countHomePuts()).toBe(0);

    // Control: a real home edit still saves.
    await act(async () => {
      homeEditor.textContent = "Edited home body";
      fireEvent.input(homeEditor);
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(countHomePuts()).toBe(1);
    expect(getRequestBody(fetchMock, "/api/home", "PUT")).toMatchObject({
      body: expect.stringContaining("Edited home body"),
    });
  });

  it("autosaves the latest rich-text Home body through the Wails binding", async () => {
    const updatedHomeResponse = {
      id: "home",
      type: "home",
      title: "Home",
      description: "",
      path: "data/home.md",
      body: "Updated Home body\n",
    };
    const wailsUpdateHome = vi.fn(async (_request: { title: string; description: string; body: string }) => updatedHomeResponse);
    stubWailsBindings({ UpdateHome: wailsUpdateHome });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    const homeEditor = await screen.findByLabelText("Home body editor");
    await user.click(homeEditor);
    await user.type(homeEditor, "Updated Home body");

    await waitFor(() => {
      expect(wailsUpdateHome).toHaveBeenCalled();
    });
    expect(wailsUpdateHome.mock.calls[0][0]).toMatchObject({
      body: expect.stringContaining("Updated Home body"),
    });
    expect(fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/home" && (requestInit?.method ?? "GET") === "PUT";
    })).toBe(false);
  });

  it("saves home content through the Wails UpdateHome binding when running inside the desktop app", async () => {
    const updatedHomeResponse = {
      id: "home",
      type: "home",
      title: "Home",
      description: "",
      path: "data/home.md",
      body: "# Local workspace home\n\nHello from home",
    };
    const wailsUpdateHome = vi.fn(async (_request: { title: string; description: string; body: string }) => updatedHomeResponse);
    stubWailsBindings({ UpdateHome: wailsUpdateHome });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    const homeEditor = await screen.findByLabelText("Home body editor");
    await user.click(homeEditor);
    await user.type(homeEditor, "Hello from home");

    await waitFor(() => {
      expect(wailsUpdateHome).toHaveBeenCalled();
    });
    const callArgs = wailsUpdateHome.mock.calls[0][0];
    expect(callArgs.body).toContain("Hello from home");

    // Home saves never hit the HTTP PUT endpoint in the desktop app.
    const httpPut = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/home" && (requestInit?.method ?? "GET") === "PUT";
    });
    expect(httpPut).toBe(false);
  });

  it("creates a graph through the Wails CreateGraph binding when running inside the desktop app", async () => {
    const wailsCreateGraph = vi.fn(async () => ({ name: "execution/archived" }));
    stubWailsBindings({ CreateGraph: wailsCreateGraph });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add subdirectory" }));
    const subdirInput = await screen.findByLabelText("New subdirectory name");
    await user.type(subdirInput, "archived");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(wailsCreateGraph).toHaveBeenCalledWith({ name: "execution/archived" });
    });

    // Graph creation never hits the HTTP API in the desktop app.
    const httpCreate = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/graphs" && (requestInit?.method ?? "GET") === "POST";
    });
    expect(httpCreate).toBe(false);
  });

  it("deletes a graph through the Wails DeleteGraph binding when running inside the desktop app", async () => {
    const wailsDeleteGraph = vi.fn(async () => ({ deleted: true, name: "execution" }));
    stubWailsBindings({ DeleteGraph: wailsDeleteGraph });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    // Deleting a graph asks for confirmation first.
    expect(wailsDeleteGraph).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Delete graph" }));

    await waitFor(() => {
      expect(wailsDeleteGraph).toHaveBeenCalledWith({ name: "execution" });
    });

    // Graph deletion never hits the HTTP API in the desktop app.
    const httpDelete = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/graphs/execution" && (requestInit?.method ?? "GET") === "DELETE";
    });
    expect(httpDelete).toBe(false);
  });

  it("toggles the canvas view through the Wails binding when running inside the desktop app", async () => {
    const wailsToggleCanvas = vi.fn(async () => ({ name: "execution", canvasDisabled: true }));
    stubWailsBindings({ UpdateGraphCanvasDisabled: wailsToggleCanvas });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Disable canvas view" }));

    await waitFor(() => {
      expect(wailsToggleCanvas).toHaveBeenCalledWith({ graphPath: "execution", disabled: true });
    });

    const httpToggle = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/graphs/execution/canvas-disabled" && (requestInit?.method ?? "GET") === "PUT";
    });
    expect(httpToggle).toBe(false);
  });

  it("sets a graph color through the Wails binding when running inside the desktop app", async () => {
    const wailsSetGraphColor = vi.fn(async () => ({ name: "execution", color: "rose" }));
    stubWailsBindings({ UpdateGraphColor: wailsSetGraphColor });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.hover(await screen.findByRole("menuitem", { name: "Color" }));
    // fireEvent.click instead of user.click: userEvent's pointer simulation does
    // not propagate Radix radio-item selection inside a dropdown submenu in
    // jsdom, so the value change never reaches onSetGraphColor.
    const roseRadio = await screen.findByRole("menuitemradio", { name: "Rose" });
    fireEvent.click(roseRadio);

    await waitFor(() => {
      expect(wailsSetGraphColor).toHaveBeenCalledWith({ graphPath: "execution", color: "rose" });
    });

    const httpColor = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/graphs/execution/color" && (requestInit?.method ?? "GET") === "PUT";
    });
    expect(httpColor).toBe(false);
  });

  it("shows a header Saving… chip while autosaving and a Saved flash when it lands", async () => {
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    const updatedDocumentResponse = {
      ...documentResponse,
      title: "Overview updated",
    };

    // Keep the autosave PUT in flight so we can observe the "Saving…" state
    // before it resolves into the brief "Saved" flash.
    let resolveDocumentPut: (value: typeof updatedDocumentResponse) => void = () => {};
    const documentPutPromise = new Promise<typeof updatedDocumentResponse>((resolve) => {
      resolveDocumentPut = resolve;
    });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1") {
        if ((init?.method ?? "GET") === "PUT") {
          return documentPutPromise;
        }

        return documentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const titleInput = await screen.findByRole("textbox", { name: "Document title" });

    vi.useFakeTimers();
    await act(async () => {
      fireEvent.change(titleInput, { target: { value: "Overview updated" } });
    });

    // The 400ms autosave debounce fires; the PUT stays unresolved, so the
    // header should report "Saving…".
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    const header = document.querySelector(".workspace-shell-header");
    expect(header).not.toBeNull();
    expect(within(header as HTMLElement).getByText("Saving…")).toBeInTheDocument();

    // Resolve the PUT: the header should flash "Saved"…
    await act(async () => {
      resolveDocumentPut(updatedDocumentResponse);
    });
    expect(within(header as HTMLElement).getByText("Saved")).toBeInTheDocument();

    // …then fade out after the flash window.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2200);
    });
    expect(within(header as HTMLElement).queryByText("Saved")).not.toBeInTheDocument();
  });

  it("saves pending document edits before switching to another node", async () => {
    const graphTreeWithTwoFiles = {
      ...graphTreeResponse,
      graphs: [
        {
          ...graphTreeResponse.graphs[0],
          files: [
            graphTreeResponse.graphs[0].files[0],
            {
              id: "note-2",
              type: "note",
              title: "Follow Up",
              path: "data/graphs/execution/follow-up.md",
              fileName: "follow-up.md",
            },
          ],
        },
      ],
    };
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow Up",
          description: "Execution follow-up",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 460, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    let noteOne = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };
    const noteTwo = {
      id: "note-2",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Follow Up",
      description: "Execution follow-up",
      path: "data/graphs/execution/follow-up.md",
      tags: [],
      body: "Follow up body\n",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeWithTwoFiles;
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title: string };
        noteOne = {
          ...noteOne,
          title: body.title,
        };
        return noteOne;
      }

      if (url === "/api/documents/note-1") {
        return noteOne;
      }

      if (url === "/api/documents/note-2") {
        return noteTwo;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    const overviewButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (overviewButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(overviewButton);

    const titleInput = await screen.findByRole("textbox", { name: "Document title" });
    fireEvent.change(titleInput, { target: { value: "Overview updated" } });

    await user.click(screen.getByRole("button", { name: "To contents" }));
    const followUpButton = (await screen.findByText("follow-up.md")).closest('[data-sidebar="menu-sub-button"]');
    if (followUpButton === null) {
      throw new Error("missing follow-up file button");
    }

    await user.click(followUpButton);

    await waitFor(() => {
      expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toMatchObject({
        title: "Overview updated",
      });
    });

    await screen.findByText("Follow up body");

    await user.click(await screen.findByText("overview.md"));

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview updated");
    });
  });

  it("preserves edited content after switching nodes and back", async () => {
    const graphTreeWithTwoFiles = {
      ...graphTreeResponse,
      graphs: [
        {
          ...graphTreeResponse.graphs[0],
          files: [
            graphTreeResponse.graphs[0].files[0],
            {
              id: "note-2",
              type: "note",
              title: "Follow Up",
              path: "data/graphs/execution/follow-up.md",
              fileName: "follow-up.md",
            },
          ],
        },
      ],
    };
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow Up",
          description: "Execution follow-up",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 460, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    let noteOne = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "",
      links: [],
      relatedNoteIds: [],
    };
    const noteTwo = {
      id: "note-2",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Follow Up",
      description: "Execution follow-up",
      path: "data/graphs/execution/follow-up.md",
      tags: [],
      body: "Follow up body\n",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeWithTwoFiles;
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { body: string };
        noteOne = {
          ...noteOne,
          body: body.body,
        };
        return noteOne;
      }

      if (url === "/api/documents/note-1") {
        return noteOne;
      }

      if (url === "/api/documents/note-2") {
        return noteTwo;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const executionButton = await findSidebarTreeButton("Execution");
    await user.click(executionButton);
    await expandSidebarGraph("Execution");
    await screen.findByTestId("flow-node-note-1");

    const overviewButton = await findSidebarTreeButton("overview.md", "file");
    await user.click(overviewButton);

    const editorSurface = await screen.findByLabelText("Document body editor");
    await user.click(editorSurface);
    await user.type(editorSurface, "alpha{enter}{enter}{enter}beta");

    await waitFor(() => {
      const requestBody = getRequestBody(fetchMock, "/api/documents/note-1", "PUT") as {
        body: string;
        blocks?: Array<{ type: string; data: Record<string, unknown> }>;
      };
      expect(requestBody.body).toContain("alpha");
      expect(requestBody.body).toContain("beta");
      // Autosave sends canonical block JSON so the store persists exactly what
      // the editor produced instead of re-deriving it from markdown.
      expect(Array.isArray(requestBody.blocks)).toBe(true);
      expect(JSON.stringify(requestBody.blocks)).toContain("alpha");
    }, { timeout: 2000 });

    await user.click(screen.getByRole("button", { name: "To contents" }));
    const followUpButton = await findSidebarTreeButton("follow-up.md", "file");
    await user.click(followUpButton);
    await screen.findByText("Follow up body");

    await user.click(await screen.findByText("overview.md"));

    await waitFor(() => {
      const refreshedEditor = screen.getByLabelText("Document body editor");
      expect(refreshedEditor.textContent).toContain("alpha");
      expect(refreshedEditor.textContent).toContain("beta");
    });
  });

  it("opens graph documents from selected canvas nodes", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Details",
          description: "Execution details",
          path: "data/graphs/execution/details.md",
          featureSlug: "execution",
          position: { x: 460, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };
    const note1DocumentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "## Overview body\n\n### Details\n",
      links: [],
      relatedNoteIds: [],
    };
    const note2DocumentResponse = {
      id: "note-2",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Details",
      description: "Execution details",
      path: "data/graphs/execution/details.md",
      tags: [],
      body: "Details body\n",
      links: [],
      relatedNoteIds: [],
    };

    let persistedWorkspace = workspaceResponse;
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { panelWidths: typeof workspaceResponse.panelWidths };
          persistedWorkspace = { ...workspaceResponse, panelWidths: body.panelWidths };
          return persistedWorkspace;
        }

        return persistedWorkspace;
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return note1DocumentResponse;
      }

      if (url === "/api/documents/note-2") {
        return note2DocumentResponse;
      }

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    expect(screen.queryByRole("button", { name: "Document" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Select note-1" }));

    const headerTrailing = document.querySelector(".workspace-shell-header-trailing");
    if (!(headerTrailing instanceof HTMLElement)) {
      throw new Error("missing header trailing section");
    }

    await waitFor(() => {
      expect(within(headerTrailing).getByRole("button", { name: "Settings" })).toBeInTheDocument();
      expect(within(headerTrailing).getByRole("button", { name: "Search" })).toBeInTheDocument();
      expect(within(headerTrailing).getByRole("button", { name: "Calendar" })).toBeInTheDocument();
    });

    await user.dblClick(screen.getByRole("button", { name: "Open note-1" }));
    const documentLayout = await screen.findByLabelText("Document content layout");
    expect(documentLayout).toBeInTheDocument();
    expect(within(screen.getByLabelText("Document body editor")).getByRole("heading", { name: "Overview body", level: 2 })).toBeInTheDocument();
    expect(screen.queryByLabelText("Graph node document panel")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close thread from Overview" }));
    await screen.findByTestId("flow-node-note-2");

    await user.click(screen.getByRole("button", { name: "Select note-2" }));
    await user.dblClick(screen.getByRole("button", { name: "Open note-2" }));
    await waitFor(() => {
      expect(screen.getByLabelText("Right pane")).toHaveAttribute("data-focus", "false");
    });

    expect(await screen.findByDisplayValue("Details")).toBeInTheDocument();
    expect(screen.getByText("Details body")).toBeInTheDocument();
  });

  it("allows ctrl-click multi-select to enable merge actions", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow Up",
          description: "Execution follow-up",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 460, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    installFetchMock((url) => {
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    const firstNode = document.querySelector('[data-nodeid="note-1"]');
    const secondNode = document.querySelector('[data-nodeid="note-2"]');
    if (!(firstNode instanceof HTMLElement) || !(secondNode instanceof HTMLElement)) {
      throw new Error("missing graph overlay nodes");
    }

    fireEvent.click(firstNode, { ctrlKey: true });
    fireEvent.click(secondNode, { ctrlKey: true });

    expect(await screen.findByText("2 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Merge" })).toBeInTheDocument();
  });

  it("opens a sidebar file in the center pane on single click and keeps it open when calendar is toggled", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    installFetchMock((url) => {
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return documentResponse;
      }

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]') as HTMLElement | null;
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    expect(within(fileButton).queryByText("Overview")).not.toBeInTheDocument();
    await user.click(fileButton);
    expect(await screen.findByLabelText("Document content layout")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview");
    expect(screen.queryByLabelText("Graph node document")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Document" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Close document" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete document" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Calendar" }));
    expect(await screen.findByText("No entries for this day.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Document" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Calendar" }));
    expect(await screen.findByText("Overview body")).toBeInTheDocument();
    expect(screen.queryByText("No entries for this day.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Document" })).not.toBeInTheDocument();
  });

  it("shows Home after closing a node whose graph has canvas view disabled", async () => {
    const disabledGraphTree = {
      ...graphTreeResponse,
      graphs: graphTreeResponse.graphs.map((graph) => ({ ...graph, canvasDisabled: true })),
    };
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };

    installFetchMock((url) => {
      if (url === "/api/workspace") return workspaceResponse;
      if (url === "/api/graphs") return disabledGraphTree;
      if (url === "/api/graphs/note") return noteGraphs("execution");
      if (url === "/api/graphs/task") return emptyGraphLists.tasks;
      if (url === "/api/graphs/command") return emptyGraphLists.commands;
      if (url === "/api/graph-canvas?graph=execution") {
        return {
          selectedGraph: "execution",
          availableGraphs: ["execution"],
          layerGuidance: { magneticThresholdPx: 18, guides: [] },
          nodes: [],
          edges: [],
        };
      }
      if (url === "/api/documents/note-1") return documentResponse;
      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await expandSidebarGraph("Execution");
    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]') as HTMLElement | null;
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }
    await user.click(fileButton);
    expect(await screen.findByLabelText("Document content layout")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Close thread from Overview" }));

    expect(await screen.findByLabelText("Home body editor")).toBeInTheDocument();
    expect(screen.queryByLabelText("Document thread")).not.toBeInTheDocument();
    expect(screen.queryByTestId("flow-node-note-1")).not.toBeInTheDocument();
  });

  it("switches workspaces from the sidebar selector and refreshes the graph tree", async () => {
    const globalPath = "/tmp/flow-global";
    const localPath = "/tmp/flow-local";
    const localHomeResponse = {
      ...homeResponse,
      body: "# Local workspace home\n",
    };
    let persistedWorkspace = {
      ...workspaceResponse,
      scope: "global",
      workspacePath: globalPath,
      workspaceSelectionEnabled: true,
      workspaces: [
        { scope: "global", workspacePath: globalPath },
        { scope: "local", workspacePath: localPath },
      ],
    };
    let currentGraphTree = graphTreeResponse;
    const workspaceSelectDeferred = createDeferredValue<typeof persistedWorkspace>();

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return persistedWorkspace;
      }

      if (url === "/api/graphs") {
        return {
          ...currentGraphTree,
          home: persistedWorkspace.workspacePath === localPath ? localHomeResponse : homeResponse,
        };
      }

      if (url === "/api/graph-canvas?graph=execution") {
        return {
          selectedGraph: "execution",
          availableGraphs: ["execution"],
          layerGuidance: {
            magneticThresholdPx: 18,
            guides: [],
          },
          nodes: [
            {
              id: "note-1",
              type: "note",
              graph: "execution",
              title: "Overview",
              description: "Execution overview",
              path: "data/graphs/execution/overview.md",
              featureSlug: "execution",
              position: { x: 140, y: 120 },
              positionPersisted: false,
            },
          ],
          edges: [],
        };
      }

      if (url === "/api/graph-canvas?graph=operations") {
        return {
          selectedGraph: "operations",
          availableGraphs: ["operations"],
          layerGuidance: {
            magneticThresholdPx: 18,
            guides: [],
          },
          nodes: [
            {
              id: "note-local-1",
              type: "note",
              graph: "operations",
              title: "Local note",
              description: "Operations note",
              path: "data/graphs/operations/local-note.md",
              featureSlug: "operations",
              position: { x: 220, y: 180 },
              positionPersisted: false,
            },
          ],
          edges: [],
        };
      }

      if (url === "/api/workspace/select" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as { workspacePath?: string };
        if (body.workspacePath === localPath) {
          persistedWorkspace = {
            ...persistedWorkspace,
            scope: "local",
            workspacePath: localPath,
          };
          currentGraphTree = {
            ...graphTreeResponse,
            graphs: [
              {
                ...graphTreeResponse.graphs[0],
                graphPath: "operations",
                displayName: "Operations",
                files: [
                  {
                    id: "note-local-1",
                    type: "note",
                    title: "Local note",
                    path: "data/graphs/operations/local-note.md",
                    fileName: "local-note.md",
                  },
                ],
                directCount: 1,
                totalCount: 1,
                countLabel: "1 direct / 1 total",
              },
            ],
          };
          // Keep the request pending so we can assert loading UI while switching.
          return workspaceSelectDeferred.promise;
        }
        return persistedWorkspace;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const workspaceSelect = await screen.findByLabelText("Workspace");
    expect((workspaceSelect as HTMLSelectElement).value).toBe(globalPath);
    expect(await screen.findByText("Execution")).toBeInTheDocument();

    const executionButton = screen.getByText("Execution").closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    expect(await screen.findByTestId("flow-node-note-1")).toBeInTheDocument();

    await user.selectOptions(workspaceSelect, localPath);

    expect(await screen.findByText("Loading workspace...")).toBeInTheDocument();

    await act(async () => {
      workspaceSelectDeferred.resolve(persistedWorkspace);
    });

    await waitFor(() => {
      expect(getRequestBody(fetchMock, "/api/workspace/select", "PUT")).toEqual({ workspacePath: localPath });
    });

    await waitFor(() => {
      expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe(localPath);
    });
    expect(screen.queryByText("Loading workspace...")).not.toBeInTheDocument();

    expect(await screen.findByText("Operations")).toBeInTheDocument();
    expect(screen.queryByText("Execution")).not.toBeInTheDocument();
    expect(screen.queryByTestId("flow-node-note-1")).not.toBeInTheDocument();
    expect(await screen.findByLabelText("Home content layout")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByLabelText("Home body editor").textContent ?? "").toContain("Local workspace home");
    });

    // The new workspace's tree starts collapsed instead of inheriting the
    // previous workspace's expansion state.
    const operationsRow = screen.getByText("Operations").closest("li");
    if (operationsRow === null) {
      throw new Error("missing operations graph row");
    }
    expect(within(operationsRow).getByRole("button", { name: "Expand" })).toBeInTheDocument();

    const operationsButton = screen.getByText("Operations").closest('[data-sidebar="menu-sub-button"]');
    if (operationsButton === null) {
      throw new Error("missing operations graph button");
    }

    await user.click(operationsButton);
    expect(await screen.findByTestId("flow-node-note-local-1")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/graph-canvas?graph=operations", expect.anything());
  });

  it("waits for an in-flight Home autosave before switching workspaces", async () => {
    const globalPath = "/tmp/flow-global";
    const localPath = "/tmp/flow-local";
    const globalHomeResponse = { ...homeResponse, body: "# Global home\n" };
    const localHomeResponse = { ...homeResponse, body: "# Local home\n" };
    const editedGlobalHomeResponse = { ...globalHomeResponse, body: "Edited global home\n" };
    let persistedWorkspace = {
      ...workspaceResponse,
      scope: "global",
      workspacePath: globalPath,
      workspaceSelectionEnabled: true,
      workspaces: [
        { scope: "global", workspacePath: globalPath },
        { scope: "local", workspacePath: localPath },
      ],
    };
    const homeSaveDeferred = createDeferredValue<typeof editedGlobalHomeResponse>();

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return persistedWorkspace;
      }

      if (url === "/api/graphs") {
        return {
          ...graphTreeResponse,
          home: persistedWorkspace.workspacePath === localPath ? localHomeResponse : globalHomeResponse,
        };
      }

      if (url === "/api/home" && init?.method === "PUT") {
        return homeSaveDeferred.promise;
      }

      if (url === "/api/workspace/select" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as { workspacePath?: string };
        if (body.workspacePath === localPath) {
          persistedWorkspace = {
            ...persistedWorkspace,
            scope: "local",
            workspacePath: localPath,
          };
        }
        return persistedWorkspace;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    render(<ThemeProvider><App /></ThemeProvider>);

    const workspaceSelect = await screen.findByLabelText("Workspace");
    const homeEditor = await screen.findByLabelText("Home body editor");
    expect(homeEditor.textContent ?? "").toContain("Global home");

    homeEditor.textContent = "Edited global home";
    fireEvent.input(homeEditor);

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([requestURL, requestInit]) => {
        const value = String(requestURL);
        return value === "/api/home" && (requestInit?.method ?? "GET") === "PUT";
      })).toBe(true);
    }, { timeout: 2000 });

    fireEvent.change(workspaceSelect, { target: { value: localPath } });

    // The switch must wait for the old workspace's Home save to settle before
    // asking the server to swap roots; otherwise that save lands in the new
    // workspace and replaces its Home content.
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const value = String(requestURL);
      return value === "/api/workspace/select" && (requestInit?.method ?? "GET") === "PUT";
    })).toBe(false);

    await act(async () => {
      homeSaveDeferred.resolve(editedGlobalHomeResponse);
    });

    await waitFor(() => {
      expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe(localPath);
    });
    await waitFor(() => {
      const text = screen.getByLabelText("Home body editor").textContent ?? "";
      expect(text).toContain("Local home");
      expect(text).not.toContain("Edited global home");
    });
  });

  it("lets a graph with direct files collapse and expand its file list", async () => {
    installFetchMock((url) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const graphRow = (await screen.findByText("Execution")).closest("li");
    if (graphRow === null) {
      throw new Error("missing execution graph row");
    }

    await expandSidebarGraph("Execution");
    await screen.findByText("overview.md");

    await user.click(within(graphRow).getByRole("button", { name: "Collapse" }));
    expect(screen.queryByText("overview.md")).not.toBeInTheDocument();

    await user.click(within(graphRow).getByRole("button", { name: "Expand" }));
    expect(await screen.findByText("overview.md")).toBeInTheDocument();
  });

  it("renames a graph from the content tree", async () => {
    let currentGraphTree = graphTreeResponse;

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
      }

      if (url === "/api/graphs/execution" && (init?.method ?? "GET") === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { name: string };
        currentGraphTree = {
          ...graphTreeResponse,
          graphs: [
            {
              ...graphTreeResponse.graphs[0],
              graphPath: body.name,
              displayName: "Shipping",
            },
          ],
        };
        return { name: body.name };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByLabelText("Graph path");
    await user.clear(input);
    await user.type(input, "Shipping");
    await user.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() => {
      expect(getRequestBody(fetchMock, "/api/graphs/execution", "PATCH")).toEqual({ name: "Shipping" });
    });

    expect(await screen.findByText("Shipping")).toBeInTheDocument();
  });

  it("renames a node from the content tree", async () => {
    let currentGraphTree = graphTreeResponse;
    const renamedDocumentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "",
      path: "data/content/execution/summary.md",
      body: "Overview body",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { fileName: string };
        currentGraphTree = {
          ...graphTreeResponse,
          graphs: [
            {
              ...graphTreeResponse.graphs[0],
              files: [
                {
                  ...graphTreeResponse.graphs[0].files[0],
                  fileName: `${body.fileName}.md`,
                  path: `data/content/execution/${body.fileName}.md`,
                },
              ],
            },
          ],
        };
        return {
          ...renamedDocumentResponse,
          path: `data/content/execution/${body.fileName}.md`,
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    await screen.findByText("overview.md");

    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByLabelText("File name");
    await user.clear(input);
    await user.type(input, "Summary-Plan");
    await user.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() => {
      expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toEqual({ fileName: "Summary-Plan" });
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Summary-Plan.md")).toBeInTheDocument();
  });

  it("flashes the header Saved confirmation after a rename mutation", async () => {
    let currentGraphTree = graphTreeResponse;
    const renamedDocumentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "",
      path: "data/content/execution/summary.md",
      body: "Overview body",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { fileName: string };
        currentGraphTree = {
          ...graphTreeResponse,
          graphs: [
            {
              ...graphTreeResponse.graphs[0],
              files: [
                {
                  ...graphTreeResponse.graphs[0].files[0],
                  fileName: `${body.fileName}.md`,
                  path: `data/content/execution/${body.fileName}.md`,
                },
              ],
            },
          ],
        };
        return {
          ...renamedDocumentResponse,
          path: `data/content/execution/${body.fileName}.md`,
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    await screen.findByText("overview.md");

    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByLabelText("File name");
    await user.clear(input);
    await user.type(input, "Summary-Plan");

    const header = document.querySelector(".workspace-shell-header");
    expect(header).not.toBeNull();
    expect(within(header as HTMLElement).queryByText("Saved")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() => {
      expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toEqual({ fileName: "Summary-Plan" });
    });

    // Manual mutations persist content too: their success must flash the same
    // header "Saved" confirmation that autosaves do.
    await waitFor(() => {
      expect(within(header as HTMLElement).getByText("Saved")).toBeInTheDocument();
    });
  });

  it("deletes a node from the content tree", async () => {
    let currentGraphTree = graphTreeResponse;

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "DELETE") {
        currentGraphTree = {
          ...graphTreeResponse,
          graphs: [
            {
              ...graphTreeResponse.graphs[0],
              directCount: 0,
              totalCount: 0,
              countLabel: "0 direct / 0 total",
              files: [],
            },
          ],
        };
        return { deleted: true, id: "note-1", path: "data/content/execution/overview.md" };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    await screen.findByText("overview.md");

    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));

    expect(await screen.findByText("This removes Overview from the workspace.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete document" }));

    await waitFor(() => {
      const deleteCall = fetchMock.mock.calls.find(([url, requestInit]) => {
        const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
        return requestURL === "/api/documents/note-1" && (requestInit?.method ?? "GET") === "DELETE";
      });
      expect(deleteCall).toBeDefined();
    });

    await waitFor(() => {
      expect(screen.queryByText("overview.md")).not.toBeInTheDocument();
    });
  });

  it("shows the blocking reason inside the delete dialog when delete fails", async () => {
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "DELETE") {
        return jsonResponse({ error: "cannot delete node \"note-1\": it is referenced by \"Overview\" (data/content/execution/overview.md); remove or update the inline reference before deleting" }, { status: 400 });
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");

    await screen.findByText("overview.md");

    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText("This removes Overview from the workspace.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete document" }));

    // The dialog stays open and shows the backend's blocking reason.
    await screen.findByText(/cannot delete node "note-1"/);
    expect(screen.getByText(/referenced by/)).toBeInTheDocument();
    // The node must not have been removed from the tree.
    expect(screen.getByText("overview.md")).toBeInTheDocument();

    // Reopening the dialog clears the stale error.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await waitFor(() => {
      expect(screen.queryByText(/cannot delete node "note-1"/)).not.toBeInTheDocument();
    });
  });

  it("force deletes a blocked node and strips dangling references", async () => {
    let currentGraphTree = graphTreeResponse;

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "DELETE") {
        const parsedBody = init?.body == null ? null : JSON.parse(String(init.body));
        if (parsedBody?.force === true) {
          currentGraphTree = {
            ...graphTreeResponse,
            graphs: [
              {
                ...graphTreeResponse.graphs[0],
                directCount: 0,
                totalCount: 0,
                countLabel: "0 direct / 0 total",
                files: [],
              },
            ],
          };
          return { deleted: true, id: "note-1", path: "data/content/execution/overview.md", strippedReferences: ["data/content/notes/reference.md"] };
        }

        return jsonResponse({ error: "cannot delete node \"note-1\": it is referenced by \"Overview\" (data/content/execution/overview.md); remove or update the inline reference before deleting" }, { status: 400 });
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");
    await screen.findByText("overview.md");

    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText("This removes Overview from the workspace.")).toBeInTheDocument();

    // First attempt is blocked and the reason is shown in the dialog.
    await user.click(screen.getByRole("button", { name: "Delete document" }));
    await screen.findByText(/cannot delete node "note-1"/);
    expect(screen.getByText(/referenced by/)).toBeInTheDocument();

    // The force delete path sends {force: true} and succeeds.
    await user.click(screen.getByRole("button", { name: "Force delete & strip references" }));

    await waitFor(() => {
      const forceCall = fetchMock.mock.calls.find(([requestURL, requestInit]) => {
        const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
        const initBody = requestInit?.body == null ? null : String(requestInit.body);
        return urlString === "/api/documents/note-1"
          && (requestInit?.method ?? "GET") === "DELETE"
          && initBody != null
          && JSON.parse(initBody).force === true;
      });
      expect(forceCall).toBeDefined();
    });

    // The node is removed from the tree and the dialog closes.
    await waitFor(() => {
      expect(screen.queryByText("overview.md")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.queryByText(/Force delete & strip references/)).not.toBeInTheDocument();
    });

    // The success message names the document that was cleaned up.
    await screen.findByText(/dangling references stripped from reference\.md/);
  });

  it("deletes through the Wails binding when running inside the desktop app", async () => {
    let currentGraphTree = graphTreeResponse;
    const wailsDelete = vi.fn(async (request: { documentID: string; force?: boolean }) => {
      if (!request.force) {
        throw new Error("cannot delete node \"note-1\": it is referenced by \"Overview\" (data/content/execution/overview.md); remove or update the inline reference before deleting");
      }
      currentGraphTree = {
        ...graphTreeResponse,
        graphs: [
          {
            ...graphTreeResponse.graphs[0],
            directCount: 0,
            totalCount: 0,
            countLabel: "0 direct / 0 total",
            files: [],
          },
        ],
      };
      return { path: "data/content/execution/overview.md", strippedReferences: ["data/content/notes/reference.md"] };
    });
    stubWailsBindings({ DeleteDocument: wailsDelete });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");
    await screen.findByText("overview.md");

    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(await screen.findByText("This removes Overview from the workspace.")).toBeInTheDocument();

    // The first (non-force) call rejects with the blocking reason, shown in the dialog.
    await user.click(screen.getByRole("button", { name: "Delete document" }));
    await screen.findByText(/cannot delete node "note-1"/);
    expect(screen.getByText(/referenced by/)).toBeInTheDocument();

    // Force delete goes through the binding and names the stripped referencer.
    await user.click(screen.getByRole("button", { name: "Force delete & strip references" }));

    await waitFor(() => {
      expect(wailsDelete).toHaveBeenCalledWith({ documentID: "note-1", force: true });
    });
    await waitFor(() => {
      expect(screen.queryByText("overview.md")).not.toBeInTheDocument();
    });
    await screen.findByText(/dangling references stripped from reference\.md/);

    // Deletes never hit the HTTP API in the desktop app.
    const httpDelete = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString.startsWith("/api/documents/") && (requestInit?.method ?? "GET") === "DELETE";
    });
    expect(httpDelete).toBe(false);
  });

  it("creates a node through the Wails binding when running inside the desktop app", async () => {
    const wailsCreate = vi.fn(async (request: { id: string; type: string; graph: string; fileName: string; title: string; featureSlug: string }) => ({
      id: request.id,
      type: request.type,
      featureSlug: request.featureSlug,
      graph: request.graph,
      title: request.title,
      description: "",
      path: `data/content/${request.graph}/${request.fileName}.md`,
      body: "",
      links: [],
      relatedNoteIds: [],
    }));
    stubWailsBindings({ CreateDocument: wailsCreate });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/graph-canvas?graph=execution") {
        return {
          selectedGraph: "execution",
          availableGraphs: ["execution"],
          layerGuidance: { magneticThresholdPx: 18, guides: [] },
          nodes: [],
          edges: [],
        };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Add note" }));

    const input = await screen.findByLabelText("File name");
    await user.type(input, "shipping");
    await user.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(wailsCreate).toHaveBeenCalled();
    });
    const payload = wailsCreate.mock.calls[0][0];
    expect(payload).toMatchObject({ type: "note", graph: "execution", fileName: "shipping" });

    // Creates never hit the HTTP API in the desktop app.
    const httpCreate = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents" && (requestInit?.method ?? "GET") === "POST";
    });
    expect(httpCreate).toBe(false);
  });

  it("merges selected nodes through the Wails binding when running inside the desktop app", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
        {
          id: "note-2",
          type: "note",
          graph: "execution",
          title: "Follow Up",
          description: "Execution follow-up",
          path: "data/graphs/execution/follow-up.md",
          featureSlug: "execution",
          position: { x: 460, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };
    const mergedDocumentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      body: "Overview body\nFollow-up body\n",
      links: [],
      relatedNoteIds: [],
    };
    const wailsMerge = vi.fn(async () => mergedDocumentResponse);
    stubWailsBindings({ MergeDocuments: wailsMerge });

    const fetchMock = installFetchMock((url, init) => {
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return mergedDocumentResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    const firstNode = document.querySelector('[data-nodeid="note-1"]');
    const secondNode = document.querySelector('[data-nodeid="note-2"]');
    if (!(firstNode instanceof HTMLElement) || !(secondNode instanceof HTMLElement)) {
      throw new Error("missing graph overlay nodes");
    }

    fireEvent.click(firstNode, { ctrlKey: true });
    fireEvent.click(secondNode, { ctrlKey: true });

    await screen.findByText("2 selected");
    await user.click(screen.getByRole("button", { name: "Merge" }));

    await waitFor(() => {
      expect(wailsMerge).toHaveBeenCalledWith(expect.objectContaining({ documentIds: expect.arrayContaining(["note-1", "note-2"]) }));
    });

    // Merges never hit the HTTP API in the desktop app.
    const httpMerge = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents/merge" && (requestInit?.method ?? "GET") === "POST";
    });
    expect(httpMerge).toBe(false);
  });

  it("renames a graph through the Wails binding when running inside the desktop app", async () => {
    const wailsRenameGraph = vi.fn(async () => ({ name: "Shipping" }));
    stubWailsBindings({ RenameGraph: wailsRenameGraph });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByLabelText("Graph path");
    await user.clear(input);
    await user.type(input, "Shipping");
    await user.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() => {
      expect(wailsRenameGraph).toHaveBeenCalledWith({ currentName: "execution", nextName: "Shipping" });
    });
    await screen.findByText(/Graph renamed to Shipping\./);

    // Graph renames never hit the HTTP API in the desktop app.
    const httpRename = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString.startsWith("/api/graphs/") && (requestInit?.method ?? "GET") === "PATCH";
    });
    expect(httpRename).toBe(false);
  });

  it("surfaces Wails binding errors in the rename dialog", async () => {
    const wailsRenameGraph = vi.fn(async () => {
      throw new Error("graph directory rename failed");
    });
    stubWailsBindings({ RenameGraph: wailsRenameGraph });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");

    await user.click(screen.getByRole("button", { name: "More actions for Execution" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByLabelText("Graph path");
    await user.clear(input);
    await user.type(input, "Shipping");
    await user.click(screen.getByRole("button", { name: "Rename" }));

    // The binding rejection surfaces in the dialog, which stays open.
    await screen.findByText("graph directory rename failed");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // No HTTP fallback happened.
    const httpRename = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString.startsWith("/api/graphs/") && (requestInit?.method ?? "GET") === "PATCH";
    });
    expect(httpRename).toBe(false);
  });

  it("renames a node through the Wails UpdateDocument binding when running inside the desktop app", async () => {
    const wailsUpdate = vi.fn(async () => ({
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "",
      path: "data/content/execution/summary-plan.md",
      body: "Overview body",
      links: [],
      relatedNoteIds: [],
    }));
    stubWailsBindings({ UpdateDocument: wailsUpdate });

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Execution");
    await expandSidebarGraph("Execution");
    await screen.findByText("overview.md");

    await user.click(screen.getByRole("button", { name: "More actions for overview.md" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByLabelText("File name");
    await user.clear(input);
    await user.type(input, "Summary-Plan");
    await user.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() => {
      expect(wailsUpdate).toHaveBeenCalledWith({ documentID: "note-1", patch: { fileName: "Summary-Plan" } });
    });
    await screen.findByText(/renamed to summary-plan\.md/);

    // Node renames never hit the HTTP API in the desktop app.
    const httpUpdate = fetchMock.mock.calls.some(([requestURL, requestInit]) => {
      const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
      return urlString === "/api/documents/note-1" && (requestInit?.method ?? "GET") === "PUT";
    });
    expect(httpUpdate).toBe(false);
  });

  it("persists appearance changes from the settings dialog", async () => {
    let persistedWorkspace = workspaceResponse;

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        if ((init?.method ?? "GET") === "PUT") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { appearance: typeof workspaceResponse.appearance };
          persistedWorkspace = { ...workspaceResponse, appearance: body.appearance };
          return persistedWorkspace;
        }

        return persistedWorkspace;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(await screen.findByRole("button", { name: "Appearance" }));

    expect(screen.getByRole("radio", { name: "System" })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: "Dark" }));

    await waitFor(() => {
      expect(getRequestBody(fetchMock, "/api/workspace", "PUT")).toEqual({ appearance: "dark" });
    });

    await waitFor(() => {
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(document.documentElement.dataset.theme).toBe("dark");
    });
  });

  it("shows version, license, and copyright in the settings About tab", async () => {
    installFetchMock((url) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "About" }));

    expect(await screen.findByText("0.4.0-dev")).toBeInTheDocument();
    expect(screen.getByText("Apache License 2.0")).toBeInTheDocument();
    expect(screen.getByText("Copyright (c) Flow contributors")).toBeInTheDocument();
  });

  it("de-registers a local workspace from settings", async () => {
    const globalPath = "/tmp/flow-global";
    const localPath = "/tmp/flow-local";
    let persistedWorkspace = {
      ...workspaceResponse,
      scope: "global",
      workspacePath: globalPath,
      workspaceSelectionEnabled: true,
      workspaces: [
        { scope: "global", workspacePath: globalPath },
        { scope: "local", workspacePath: localPath },
      ],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return persistedWorkspace;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/calendar-documents") {
        return [];
      }

      if (url === "/api/workspace/select" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body ?? "{}")) as { workspacePath?: string };
        if (body.workspacePath === localPath) {
          persistedWorkspace = {
            ...persistedWorkspace,
            scope: "local",
            workspacePath: localPath,
          };
        }
        return persistedWorkspace;
      }

      if (typeof url === "string" && url.startsWith("/api/workspace/local?") && init?.method === "DELETE") {
        persistedWorkspace = {
          ...persistedWorkspace,
          scope: "global",
          workspacePath: globalPath,
          workspaces: [{ scope: "global", workspacePath: globalPath }],
        };
        return persistedWorkspace;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.queryByRole("button", { name: `De-register ${localPath}` })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Workspaces" }));

    // New flow: select the workspace row, then De-register from the Action menu.
    const rowCheckbox = await screen.findByLabelText(`Select ${localPath}`);
    await user.click(rowCheckbox);
    await user.click(screen.getByRole("button", { name: "Action" }));
    await user.click(await screen.findByRole("menuitem", { name: /De-register/ }));

    await waitFor(() => {
      const deleteCall = fetchMock.mock.calls.find(([requestURL, requestInit]) => {
        const value = String(requestURL);
        return value.startsWith("/api/workspace/local?") && (requestInit?.method ?? "GET") === "DELETE";
      });
      expect(deleteCall).toBeDefined();
    });

    await waitFor(() => {
      expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe(globalPath);
    });
  });

  it("rebuilds the index from settings and refreshes the open document", async () => {
    let currentGraphTree = graphTreeResponse;
    let currentDocument = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/content/execution/overview.md",
      tags: [],
      body: "Overview body\n",
      links: [],
      relatedNoteIds: [],
    };
    let currentGraphCanvas = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/content/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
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

      if (url === "/api/graph-canvas?graph=execution") {
        return currentGraphCanvas;
      }

      if (url === "/api/documents/note-1") {
        return currentDocument;
      }

      if (url === "/api/index/rebuild" && (init?.method ?? "GET") === "POST") {
        currentGraphTree = {
          ...graphTreeResponse,
          graphs: [
            {
              ...graphTreeResponse.graphs[0],
              files: [
                {
                  ...graphTreeResponse.graphs[0].files[0],
                  title: "Refreshed Overview",
                  path: "data/content/execution/refreshed-overview.md",
                  fileName: "refreshed-overview.md",
                },
              ],
            },
          ],
        };
        currentDocument = {
          ...currentDocument,
          title: "Refreshed Overview",
          path: "data/content/execution/refreshed-overview.md",
          body: "Refreshed body\n",
        };
        currentGraphCanvas = {
          ...currentGraphCanvas,
          nodes: currentGraphCanvas.nodes.map((node) => node.id === "note-1"
            ? {
                ...node,
                title: "Refreshed Overview",
                path: "data/content/execution/refreshed-overview.md",
              }
            : node),
        };
        return { rebuilt: true };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");
    await expandSidebarGraph("Execution");

    const fileButton = getSidebarTreeButton("overview.md", "file");
    await user.click(fileButton);

    expect(await screen.findByLabelText("Document content layout")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Document title" })).toHaveValue("Overview");

    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Refresh index" }));

    await waitFor(() => {
      const rebuildCall = fetchMock.mock.calls.find(([url, requestInit]) => {
        const requestURL = typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url;
        return requestURL === "/api/index/rebuild" && (requestInit?.method ?? "GET") === "POST";
      });
      expect(rebuildCall).toBeDefined();
    });

    // The Settings dialog remains open after the refresh action; close it
    // before interacting with the sidebar behind the modal.
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "To contents" }));
    expect((await screen.findAllByText("refreshed-overview.md")).length).toBeGreaterThan(0);
    expect(await screen.findByText("Refreshed body")).toBeInTheDocument();
    // The confirmation renders in both the header chip and the editor pane.
    expect((await screen.findAllByText("Index refreshed.")).length).toBeGreaterThan(0);
  });

  it("rebuilds the index and refreshes the Home body in the editor", async () => {
    let currentGraphTree = graphTreeResponse;

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return currentGraphTree;
      }

      if (url === "/api/index/rebuild" && (init?.method ?? "GET") === "POST") {
        currentGraphTree = {
          ...graphTreeResponse,
          home: { ...homeResponse, body: "# Home\n\nRefreshed home body\n" },
        };
        return { rebuilt: true };
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    const homeEditor = await screen.findByLabelText("Home body editor");
    const homeEditorRoot = () => homeEditor.querySelector(".ProseMirror") ?? homeEditor;

    // The Home editor mounts with the initial server content.
    await waitFor(() => {
      expect(homeEditorRoot().textContent).toContain("Home");
    });

    // Rebuild the index while the Home editor is mounted with content. The
    // refresh must push the freshly indexed home body into the editor instead
    // of preserving the stale in-editor state.
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Refresh index" }));

    await waitFor(() => {
      const rebuildCall = fetchMock.mock.calls.find(([requestURL, requestInit]) => {
        const urlString = typeof requestURL === "string" ? requestURL : requestURL instanceof URL ? requestURL.toString() : requestURL.url;
        return urlString === "/api/index/rebuild" && (requestInit?.method ?? "GET") === "POST";
      });
      expect(rebuildCall).toBeDefined();
    });

    await waitFor(() => {
      expect(homeEditorRoot().textContent).toContain("Refreshed home body");
    });
    expect(screen.getAllByText("Index refreshed.", { exact: true }).length).toBeGreaterThan(0);

    await waitFor(() => {
      expect(screen.queryAllByText("Index refreshed.", { exact: true })).toHaveLength(0);
    }, { timeout: 3000 });
  });

  it("downloads workspace data as a zip from settings", async () => {
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return graphTreeResponse;
      }

      if (url === "/api/graphs/note") return noteGraphs("execution");
      if (url === "/api/graphs/task") return emptyGraphLists.tasks;
      if (url === "/api/graphs/command") return emptyGraphLists.commands;

      if (url === "/api/workspace/download" && (init?.method ?? "GET") === "GET") {
        return new Response("zip-bytes", {
          status: 200,
          headers: { "Content-Type": "application/zip" },
        });
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const createObjectURLMock = vi.fn(() => "blob:flow-workspace");
    const revokeObjectURLMock = vi.fn(() => undefined);
    Object.defineProperty(URL, "createObjectURL", { value: createObjectURLMock, configurable: true });
    Object.defineProperty(URL, "revokeObjectURL", { value: revokeObjectURLMock, configurable: true });
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(screen.getByRole("button", { name: "Download workspace zip" }));

    await waitFor(() => {
      const downloadCall = fetchMock.mock.calls.find(([requestURL, requestInit]) => {
        const value = String(requestURL);
        return value === "/api/workspace/download" && (requestInit?.method ?? "GET") === "GET";
      });
      expect(downloadCall).toBeDefined();
    });

    expect(createObjectURLMock).toHaveBeenCalled();
    expect(anchorClickSpy).toHaveBeenCalled();
    expect(revokeObjectURLMock).toHaveBeenCalled();
  });

  it("shows the Home table of contents in the left sidebar and navigates headings", async () => {
    const customHomeResponse = {
      ...homeResponse,
      body: "# Home\n\n## Roadmap\n\n### Details\n",
    };

    installFetchMock((url) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return {
          ...graphTreeResponse,
          home: customHomeResponse,
        };
      }

      if (url === "/api/graphs/note") return noteGraphs("execution");
      if (url === "/api/graphs/task") return emptyGraphLists.tasks;
      if (url === "/api/graphs/command") return emptyGraphLists.commands;

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByLabelText("Home body editor");
    // Home opens its TOC from the row; the footer entry is for documents only.
    expect(screen.queryByRole("button", { name: /Show index/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Home" }));

    const toc = await screen.findByTestId("sidebar-toc-view");
    expect(within(toc).queryByRole("heading")).not.toBeInTheDocument();
    expect(await within(toc).findByRole("button", { name: "Roadmap" })).toBeInTheDocument();

    const backButton = within(toc).getByRole("button", { name: "To contents" });
    // The arrow is the only back affordance; the header label names the pane.
    expect(backButton).toHaveAttribute("title", "To contents");
    expect(within(toc).getByText("Index")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    expect(within(toc).getByRole("button", { name: "To contents" })).toBeInTheDocument();
    expect(within(toc).queryByText("Index")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Toggle Sidebar" }));
    expect(within(toc).getByText("Index")).toBeInTheDocument();

    await user.click(within(toc).getByRole("button", { name: "Details" }));

    await waitFor(() => {
      const editorSurface = screen.getByLabelText("Home body editor");
      expect(editorSurface.contains(document.activeElement)).toBe(true);
    });

    await user.click(within(toc).getByRole("button", { name: "To contents" }));
    expect(screen.queryByTestId("sidebar-toc-view")).not.toBeInTheDocument();
    expect(screen.getByText("Content")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Home" }));
    const restoredTOC = await screen.findByTestId("sidebar-toc-view");
    expect(within(restoredTOC).getByRole("button", { name: "Roadmap" })).toBeInTheDocument();

    await user.click(within(restoredTOC).getByRole("button", { name: "To contents" }));
    await user.click(screen.getByRole("button", { name: "Home" }));
    expect(await screen.findByTestId("sidebar-toc-view")).toBeInTheDocument();

    // Ctrl/Cmd+Shift+\ is the keyboard equivalent of the header arrow.
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(screen.queryByTestId("sidebar-toc-view")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Content")).toBeInTheDocument();
  });

  it("shows a document table of contents in the sidebar and returns focus to the editor on click", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };
    const documentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "# Intro Heading\n\nBody text\n\n## Deep Section\n\nMore detail\n",
      links: [{ node: "note-2", context: "related work" }],
      relatedNoteIds: ["note-2"],
      incomingLinks: [{ node: "note-3", context: "blocks review", relationships: ["blocks"] }],
    };

    installFetchMock((url) => {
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1") {
        return documentResponse;
      }

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const sidebarTOC = await screen.findByTestId("sidebar-toc-view");
    expect(await within(sidebarTOC).findByRole("button", { name: "Intro Heading" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Toggle index" })).not.toBeInTheDocument();
    expect(screen.queryByRole("separator", { name: "Resize index" })).not.toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "Toggle document properties" }));

    await waitFor(() => {
      const propertiesPanel = screen.getByLabelText("Document properties");
      const outgoingSection = within(propertiesPanel).getByLabelText("Outgoing links");
      expect(within(outgoingSection).getByTitle("1 outgoing link: note-2 (related work)")).toBeInTheDocument();
      expect(within(outgoingSection).getByText("note-2")).toBeInTheDocument();
    });

    await waitFor(() => {
      const propertiesPanel = screen.getByLabelText("Document properties");
      const incomingSection = within(propertiesPanel).getByLabelText("Incoming links");
      expect(within(incomingSection).getByText("note-3")).toBeInTheDocument();
      expect(within(incomingSection).queryByText("note-2")).not.toBeInTheDocument();
    });

    const deepSectionLink = await within(sidebarTOC).findByRole("button", { name: "Deep Section" });

    await user.click(deepSectionLink);

    await waitFor(() => {
      const editorSurface = screen.getByLabelText("Document body editor");
      expect(editorSurface.contains(document.activeElement)).toBe(true);
    });

    await user.click(within(sidebarTOC).getByRole("button", { name: "To contents" }));
    expect(screen.queryByTestId("sidebar-toc-view")).not.toBeInTheDocument();

    const footerTOC = screen.getByRole("button", { name: /Show index/ });
    await user.click(footerTOC);
    expect(await screen.findByTestId("sidebar-toc-view")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "To contents" }));
    await waitFor(() => {
      expect(fileButton.closest("[hidden]")).toBeNull();
    });
    await user.click(fileButton);
    expect(await screen.findByTestId("sidebar-toc-view")).toBeInTheDocument();
  });

  it("persists heading and strikethrough markdown through app state echoes and autosave", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };
    let persistedDocument: DocumentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          title: string;
          description: string;
          graph: string;
          tags: string[];
          body: string;
          links: Array<{ node: string; context?: string; relationships?: string[] }>;
        };
        persistedDocument = {
          ...persistedDocument,
          title: body.title,
          description: body.description,
          graph: body.graph,
          tags: body.tags,
          body: body.body,
          links: body.links,
        };
        return persistedDocument;
      }

      if (url === "/api/documents/note-1") {
        return persistedDocument;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]');
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const editorSurface = await screen.findByLabelText("Document body editor");
    await user.click(editorSurface);
    await user.type(editorSurface, "# Heading{enter}~~retire me~~");


    await waitFor(() => {
      const requestBody = getRequestBody(fetchMock, "/api/documents/note-1", "PUT") as {
        body: string;
      };
      expect(requestBody.body).toContain("# Heading");
      expect(requestBody.body).toContain("~~retire me~~");
    }, { timeout: 2000 });
  });

  it("keeps document properties independent from the sidebar table of contents", async () => {
    const graphCanvasResponse = {
      selectedGraph: "execution",
      availableGraphs: ["execution"],
      layerGuidance: {
        magneticThresholdPx: 18,
        guides: [
          { layer: 0, x: 140 },
          { layer: 1, x: 460 },
        ],
      },
      nodes: [
        {
          id: "note-1",
          type: "note",
          graph: "execution",
          title: "Overview",
          description: "Execution overview",
          path: "data/graphs/execution/overview.md",
          featureSlug: "execution",
          position: { x: 140, y: 120 },
          positionPersisted: false,
        },
      ],
      edges: [],
    };
    let persistedDocument: DocumentResponse = {
      id: "note-1",
      type: "note",
      featureSlug: "execution",
      graph: "execution",
      title: "Overview",
      description: "Execution overview",
      path: "data/graphs/execution/overview.md",
      tags: [],
      body: "# Intro Heading\n\nBody text\n\n## Deep Section\n\nMore detail\n",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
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

      if (url === "/api/graph-canvas?graph=execution") {
        return graphCanvasResponse;
      }

      if (url === "/api/documents/note-1" && (init?.method ?? "GET") === "PUT") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          title: string;
          description: string;
          graph: string;
          tags: string[];
          body: string;
          links: Array<{ node: string; context?: string; relationships?: string[] }>;
        };
        persistedDocument = {
          ...persistedDocument,
          title: body.title,
          description: body.description,
          graph: body.graph,
          tags: body.tags,
          body: body.body,
          links: body.links,
        };
        return persistedDocument;
      }

      if (url === "/api/documents/note-1") {
        return persistedDocument;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");
    await expandSidebarGraph("Execution");

    const fileButton = (await screen.findByText("overview.md")).closest('[data-sidebar="menu-sub-button"]') as HTMLElement | null;
    if (fileButton === null) {
      throw new Error("missing overview file button");
    }

    await user.click(fileButton);

    const sidebarTOC = await screen.findByTestId("sidebar-toc-view");
    const propertiesToggle = await screen.findByRole("button", { name: "Toggle document properties" });

    expect(await within(sidebarTOC).findByRole("button", { name: "Deep Section" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Toggle index" })).not.toBeInTheDocument();

    await user.click(propertiesToggle);

    const propertiesPanel = await screen.findByLabelText("Document properties");
    expect(screen.getByTestId("sidebar-toc-view")).toBeInTheDocument();
    expect(propertiesToggle).toHaveAttribute("aria-pressed", "true");

    fireEvent.change(within(propertiesPanel).getByLabelText("Document description"), {
      target: { value: "Updated overview" },
    });

    fireEvent.change(within(propertiesPanel).getByLabelText("Add outgoing link target"), {
      target: { value: "note-2" },
    });
    await user.click(within(propertiesPanel).getByRole("button", { name: "Add outgoing link" }));

    fireEvent.change(within(propertiesPanel).getByLabelText("Link type for note-2"), {
      target: { value: "depends-on" },
    });

    fireEvent.change(within(propertiesPanel).getByLabelText("Link context for note-2"), {
      target: { value: "needed for sequencing" },
    });

    await waitFor(() => {
      expect(getRequestBody(fetchMock, "/api/documents/note-1", "PUT")).toEqual({
        title: "Overview",
        description: "Updated overview",
        // The document carries no updatedAt, so the save declares no
        // precondition and the write always wins.
        baseUpdatedAt: "",
        graph: "execution",
        color: "",
        tags: [],
        body: "# Intro Heading\n\nBody text\n\n## Deep Section\n\nMore detail\n",
        // Autosave carries canonical block JSON from the editor (block JSON is
        // the store's content channel; markdown is derived for display).
        blocks: [
          { type: "header", data: { text: "Intro Heading", level: 1 } },
          { type: "paragraph", data: { text: "Body text" } },
          { type: "header", data: { text: "Deep Section", level: 2 } },
          { type: "paragraph", data: { text: "More detail" } },
        ],
        links: [
          {
            node: "note-2",
            context: "needed for sequencing",
            relationships: ["depends-on"],
          },
        ],
      });
    }, { timeout: 2000 });
  });

  it("shows empty-graph create actions and creates a note into the selected graph", async () => {
    let noteCreated = false;
    const createdDocument = {
      id: "note-new",
      type: "note",
      featureSlug: "execution",
      graph: "execution/empty",
      title: "New Note",
      description: "",
      path: "data/graphs/execution/empty/new-note-kf12oi.md",
      tags: [],
      body: "",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return {
          home: homeResponse,
          graphs: [
            {
              graphPath: "execution/empty",
              displayName: "Empty",
              directCount: noteCreated ? 1 : 0,
              totalCount: noteCreated ? 1 : 0,
              hasChildren: false,
              countLabel: noteCreated ? "1 direct / 1 total" : "0 direct / 0 total",
              files: noteCreated
                ? [
                    {
                      id: "note-new",
                      type: "note",
                      title: "New Note",
                      path: "data/graphs/execution/empty/new-note-kf12oi.md",
                      fileName: "new-note-kf12oi.md",
                    },
                  ]
                : [],
            },
          ],
        };
      }

      if (url === "/api/graphs/note") {
        return noteGraphs("execution/empty");
      }

      if (url === "/api/graphs/task") {
        return emptyGraphLists.tasks;
      }

      if (url === "/api/graphs/command") {
        return emptyGraphLists.commands;
      }

      if (url === "/api/graph-canvas?graph=execution%2Fempty") {
        return noteCreated
          ? {
              selectedGraph: "execution/empty",
              availableGraphs: ["execution/empty"],
              layerGuidance: { magneticThresholdPx: 18, guides: [{ layer: 0, x: 140 }] },
              nodes: [
                {
                  id: "note-new",
                  type: "note",
                  graph: "execution/empty",
                  title: "New Note",
                  description: "",
                  path: "data/graphs/execution/empty/new-note-kf12oi.md",
                  featureSlug: "execution",
                  position: { x: 140, y: 120 },
                  positionPersisted: false,
                },
              ],
              edges: [],
            }
          : {
              selectedGraph: "execution/empty",
              availableGraphs: ["execution/empty"],
              layerGuidance: { magneticThresholdPx: 18, guides: [] },
              nodes: [],
              edges: [],
            };
      }

      if (url === "/api/documents" && init?.method === "POST") {
        noteCreated = true;
        return createdDocument;
      }

      if (url === "/api/documents/note-new") {
        return createdDocument;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const emptyGraphButton = (await screen.findByText("Empty")).closest('[data-sidebar="menu-sub-button"]');
    if (emptyGraphButton === null) {
      throw new Error("missing empty graph button");
    }

    await user.click(emptyGraphButton);

    expect(await screen.findByText("Start this canvas")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Capture context/i }));
    await user.type(await screen.findByLabelText("File name"), "New-Note");
    await user.click(screen.getByRole("button", { name: /^Create$/i }));

    await waitFor(() => {
      const payload = getRequestBody(fetchMock, "/api/documents", "POST");
      expect(payload.type).toBe("note");
      expect(payload.graph).toBe("execution/empty");
      expect(payload.featureSlug).toBe("execution");
      expect(payload.fileName).toBe("New-Note");
      expect(payload.title).toBe("New Note");
    });

    expect(await screen.findByDisplayValue("New Note")).toBeInTheDocument();
  });

  it("refreshes the empty canvas after creating a note from the graph tree menu", async () => {
    let noteCreated = false;
    const createdDocument = {
      id: "note-new",
      type: "note",
      featureSlug: "execution",
      graph: "execution/empty",
      title: "New Note",
      description: "",
      path: "data/graphs/execution/empty/new-note-kf12oi.md",
      tags: [],
      body: "",
      links: [],
      relatedNoteIds: [],
    };

    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return {
          home: homeResponse,
          graphs: [
            {
              graphPath: "execution/empty",
              displayName: "Empty",
              directCount: noteCreated ? 1 : 0,
              totalCount: noteCreated ? 1 : 0,
              hasChildren: false,
              countLabel: noteCreated ? "1 direct / 1 total" : "0 direct / 0 total",
              files: noteCreated
                ? [
                    {
                      id: "note-new",
                      type: "note",
                      title: "New Note",
                      path: "data/graphs/execution/empty/new-note-kf12oi.md",
                      fileName: "new-note-kf12oi.md",
                    },
                  ]
                : [],
            },
          ],
        };
      }

      if (url === "/api/graphs/note") {
        return noteGraphs("execution/empty");
      }

      if (url === "/api/graphs/task") {
        return emptyGraphLists.tasks;
      }

      if (url === "/api/graphs/command") {
        return emptyGraphLists.commands;
      }

      if (url === "/api/graph-canvas?graph=execution%2Fempty") {
        return noteCreated
          ? {
              selectedGraph: "execution/empty",
              availableGraphs: ["execution/empty"],
              layerGuidance: { magneticThresholdPx: 18, guides: [{ layer: 0, x: 140 }] },
              nodes: [
                {
                  id: "note-new",
                  type: "note",
                  graph: "execution/empty",
                  title: "New Note",
                  description: "",
                  path: "data/graphs/execution/empty/new-note-kf12oi.md",
                  featureSlug: "execution",
                  position: { x: 140, y: 120 },
                  positionPersisted: false,
                },
              ],
              edges: [],
            }
          : {
              selectedGraph: "execution/empty",
              availableGraphs: ["execution/empty"],
              layerGuidance: { magneticThresholdPx: 18, guides: [] },
              nodes: [],
              edges: [],
            };
      }

      if (url === "/api/documents" && init?.method === "POST") {
        noteCreated = true;
        return createdDocument;
      }

      if (url === "/api/documents/note-new") {
        return createdDocument;
      }

      throw new Error(`Unhandled request: ${(init?.method ?? "GET")} ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const emptyGraphButton = (await screen.findByText("Empty")).closest('[data-sidebar="menu-sub-button"]');
    if (emptyGraphButton === null) {
      throw new Error("missing empty graph button");
    }

    await user.click(emptyGraphButton);

    expect(await screen.findByText("Start this canvas")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "More actions for Empty" }));
    await user.click(await screen.findByRole("menuitem", { name: /Add note/i }));
    await user.type(await screen.findByLabelText("File name"), "new-note");
    await user.click(screen.getByRole("button", { name: /^Create$/i }));

    await waitFor(() => {
      const payload = getRequestBody(fetchMock, "/api/documents", "POST");
      expect(payload.type).toBe("note");
      expect(payload.graph).toBe("execution/empty");
      expect(payload.featureSlug).toBe("execution");
      expect(payload.title).toBe("New Note");
    });

    await waitFor(() => {
      expect(screen.queryByText("Start this canvas")).not.toBeInTheDocument();
    });

    expect(await screen.findByDisplayValue("New Note")).toBeInTheDocument();
  });

  it("tolerates null graph-canvas arrays from the API when selecting a graph", async () => {
    const fetchMock = installFetchMock((url) => {
      if (url === "/api/workspace") {
        return workspaceResponse;
      }

      if (url === "/api/graphs") {
        return {
          home: homeResponse,
          graphs: [
            {
              graphPath: "execution",
              displayName: "Execution",
              directCount: 1,
              totalCount: 1,
              hasChildren: false,
              countLabel: "1 direct / 1 total",
              files: [
                {
                  id: "note-1",
                  type: "note",
                  title: "Overview",
                  path: "data/graphs/execution/overview.md",
                  fileName: "overview.md",
                },
              ],
            },
          ],
        };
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

      if (url === "/api/graph-canvas?graph=execution") {
        return {
          selectedGraph: "execution",
          availableGraphs: ["execution"],
          layerGuidance: { magneticThresholdPx: 18, guides: null },
          nodes: [
            {
              id: "note-1",
              type: "note",
              graph: "execution",
              title: "Overview",
              description: "Execution overview",
              path: "data/graphs/execution/overview.md",
              featureSlug: "execution",
              position: { x: 140, y: 120 },
              positionPersisted: false,
            },
          ],
          edges: null,
        };
      }

      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }

    await user.click(executionButton);

    expect(await screen.findByTestId("flow-node-note-1")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/graph-canvas?graph=execution", expect.anything());
  });

  it("switches to the Home workspace from a Graph and renders the HomeRichTextEditor properly", async () => {
    installFetchMock((url) => {
      if (url === "/api/workspace") return workspaceResponse;
      if (url === "/api/graphs") return graphTreeResponse;
      if (url === "/api/graphs/note") return noteGraphs("execution");
      if (url === "/api/graphs/task") return emptyGraphLists.tasks;
      if (url === "/api/graphs/command") return emptyGraphLists.commands;
      if (url === "/api/graph-canvas?graph=execution") {
        return {
          selectedGraph: "execution",
          availableGraphs: ["execution"],
          layerGuidance: { magneticThresholdPx: 18, guides: [] },
          nodes: [
            {
              id: "note-1",
              type: "note",
              graph: "execution",
              title: "Overview",
              description: "",
              path: "data/graphs/execution/overview.md",
              featureSlug: "execution",
              position: { x: 140, y: 120 },
              positionPersisted: false,
            },
          ],
          edges: [],
        };
      }
      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    // Initial state: home surface is selected
    expect(await screen.findByLabelText("Home body editor")).toBeInTheDocument();
    expect(screen.queryByTestId("react-flow-mock")).not.toBeInTheDocument();

    // Click a graph to switch to the canvas view
    const graphButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (graphButton === null) {
      throw new Error("missing execution graph button");
    }
    await user.click(graphButton);

    expect(await screen.findByTestId("react-flow-mock")).toBeInTheDocument();
    expect(screen.getByLabelText("Home body editor").closest(".home-surface")?.parentElement).toHaveStyle({ display: "none" });

    // Navigate back to Home
    await user.click(screen.getByRole("button", { name: /^Home$/i }));

    expect(await screen.findByLabelText("Home body editor")).toBeInTheDocument();
    // Home navigation awaits the live editor flush before it swaps surfaces,
    // so the canvas unmounts a microtask after the click.
    await waitFor(() => {
      expect(screen.queryByTestId("react-flow-mock")).not.toBeInTheDocument();
    });
  });

  it("leaves Home in a single editor when the center surface takes it over", async () => {
    installFetchMock((url) => {
      if (url === "/api/workspace") return workspaceResponse;
      if (url === "/api/graphs") return graphTreeResponse;
      if (url === "/api/graphs/note") return noteGraphs("execution");
      if (url === "/api/graphs/task") return emptyGraphLists.tasks;
      if (url === "/api/graphs/command") return emptyGraphLists.commands;
      if (url === "/api/graph-canvas?graph=execution") {
        return {
          selectedGraph: "execution",
          availableGraphs: ["execution"],
          layerGuidance: { magneticThresholdPx: 18, guides: [] },
          nodes: [
            {
              id: "note-1",
              type: "note",
              graph: "execution",
              title: "Overview",
              description: "",
              path: "data/graphs/execution/overview.md",
              featureSlug: "execution",
              position: { x: 140, y: 120 },
              positionPersisted: false,
            },
          ],
          edges: [],
        };
      }
      throw new Error(`Unhandled request: GET ${url}`);
    });

    const user = userEvent.setup();
    render(<ThemeProvider><App /></ThemeProvider>);

    await screen.findByText("Content");

    const executionButton = (await screen.findByText("Execution")).closest('[data-sidebar="menu-sub-button"]');
    if (executionButton === null) {
      throw new Error("missing execution graph button");
    }
    await user.click(executionButton);
    await screen.findByTestId("flow-node-note-1");

    // Open the Home tab in the right rail while a graph fills the center.
    await user.click(screen.getByRole("button", { name: "Navigate to Home" }));
    await waitFor(() => {
      expect(screen.getAllByLabelText("Home body editor")).toHaveLength(2);
    });

    // Navigating the center to Home closes the rail tab: two live editors for
    // the same document would both own the Home handle and autosave it.
    await user.click(screen.getByRole("button", { name: /^Home$/i }));

    await waitFor(() => {
      expect(screen.getAllByLabelText("Home body editor")).toHaveLength(1);
    });
    expect(document.querySelector(".app-right-sidebar")?.getAttribute("data-open")).toBe("false");
  });

  it("shows a fresh-workspace guide instead of looking empty on first load", async () => {
    installFetchMock((url) => {
      if (url === "/api/workspace") return workspaceResponse;
      if (url === "/api/graphs") {
        return {
          home: homeResponse,
          graphs: [],
        };
      }
      throw new Error(`Unhandled request: GET ${url}`);
    });

    render(<ThemeProvider><App /></ThemeProvider>);

    expect(await screen.findByLabelText("Fresh workspace guide")).toBeInTheDocument();
    expect(screen.getByText("Start with Home or create your first graph.")).toBeInTheDocument();
    expect(screen.getByLabelText("Home body editor")).toBeInTheDocument();
  });

  it("handles graph tree payloads where files is null or absent", async () => {
    installFetchMock((url) => {
      if (url === "/api/workspace") return workspaceResponse;
      if (url === "/api/graphs") {
        return {
          home: homeResponse,
          graphs: [
            {
              graphPath: "execution",
              displayName: "Execution",
              directCount: 1,
              totalCount: 1,
              hasChildren: false,
              countLabel: "1 direct / 1 total",
            },
          ],
        };
      }
      throw new Error(`Unhandled request: GET ${url}`);
    });

    render(<ThemeProvider><App /></ThemeProvider>);

    expect(await screen.findByLabelText("Home body editor")).toBeInTheDocument();
    expect(screen.getByText("Execution")).toBeInTheDocument();
  });
});
