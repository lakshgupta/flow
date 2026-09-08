import type { CalendarDocumentResponse, GraphFileUploadResponse, GraphTreeResponse, GraphValidationResponse, ReferenceTargetResponse, WorkspaceResponse, WorkspaceSnapshot } from "../types";

function normalizeGraphTreeResponse(response: GraphTreeResponse): GraphTreeResponse {
  return {
    ...response,
    graphs: response.graphs.map((graphNode) => ({
      ...graphNode,
      color: graphNode.color ?? "",
      files: graphNode.files ?? [],
    })),
  };
}

export async function requestJSON<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const payload = (await response.json()) as { error?: string };
      if (payload.error) {
        message = payload.error;
      }
    } catch {
      // Ignore non-JSON error bodies.
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

export async function loadWorkspaceSnapshot(): Promise<WorkspaceSnapshot> {
  const [workspaceData, graphTreeData] = await Promise.all([
    requestJSON<WorkspaceResponse>("/api/workspace"),
    requestJSON<GraphTreeResponse>("/api/graphs"),
  ]);

  return { workspaceData, graphTreeData: normalizeGraphTreeResponse(graphTreeData) };
}

export async function loadCalendarDocuments(): Promise<CalendarDocumentResponse[]> {
  return requestJSON<CalendarDocumentResponse[]>("/api/calendar-documents");
}

export async function selectWorkspace(workspacePath: string): Promise<WorkspaceResponse> {
  return requestJSON<WorkspaceResponse>("/api/workspace/select", {
    method: "PUT",
    body: JSON.stringify({ workspacePath }),
  });
}

export async function deregisterLocalWorkspace(workspacePath: string): Promise<WorkspaceResponse> {
  const params = new URLSearchParams({ workspacePath });
  return requestJSON<WorkspaceResponse>(`/api/workspace/local?${params.toString()}`, {
    method: "DELETE",
  });
}

export async function loadReferenceTargets(query: string, graphPath?: string, limit = 8): Promise<ReferenceTargetResponse[]> {
  const params = new URLSearchParams();
  params.set("q", query);
  params.set("limit", String(limit));
  if ((graphPath ?? "").trim() !== "") {
    params.set("graph", graphPath!.trim());
  }

  return requestJSON<ReferenceTargetResponse[]>(`/api/reference-targets?${params.toString()}`);
}

export async function loadGraphValidation(graphPath?: string): Promise<GraphValidationResponse> {
  const params = new URLSearchParams();
  if ((graphPath ?? "").trim() !== "") {
    params.set("graph", graphPath!.trim());
  }

  const query = params.toString();
  return requestJSON<GraphValidationResponse>(`/api/graph-validation${query ? `?${query}` : ""}`);
}

export type SearchFilters = {
  q: string;
  tag: string;
  title: string;
  description: string;
  content: string;
};

export function buildSearchRequestPath(filters: SearchFilters, limit: number): string {
  const params = new URLSearchParams();
  const q = filters.q.trim();
  const tag = filters.tag.trim();
  const title = filters.title.trim();
  const description = filters.description.trim();
  const content = filters.content.trim();

  if (q !== "") {
    params.set("q", q);
  }
  if (tag !== "") {
    params.set("tag", tag);
  }
  if (title !== "") {
    params.set("title", title);
  }
  if (description !== "") {
    params.set("description", description);
  }
  if (content !== "") {
    params.set("content", content);
  }

  params.set("limit", String(limit));
  return `/api/search?${params.toString()}`;
}

// Command-node task types (Taskfile execution).

export type CommandTaskInfo = {
  name: string;
  desc: string;
};

export type CommandRunStart = {
  runId: string;
};

export type CommandRunStatus = {
  runId: string;
  commandId: string;
  taskName: string;
  status: "running" | "success" | "failed" | "timeout" | "cancelled";
  exitCode: number;
  error: string;
  output: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
};

export async function loadCommandTasks(documentId: string): Promise<CommandTaskInfo[]> {
  const response = await requestJSON<{ tasks: CommandTaskInfo[] }>(`/api/commands/${encodeURIComponent(documentId)}/tasks`);
  return response.tasks;
}

export async function startCommandRun(documentId: string, task: string): Promise<CommandRunStart> {
  return requestJSON<CommandRunStart>(`/api/commands/${encodeURIComponent(documentId)}/run`, {
    method: "POST",
    body: JSON.stringify({ task }),
  });
}

export async function loadCommandRunStatus(runId: string): Promise<CommandRunStatus> {
  return requestJSON<CommandRunStatus>(`/api/command-runs/${encodeURIComponent(runId)}`);
}

/** Cancels a running task run. Resolves with the terminal (cancelled)
 *  snapshot; rejects when the run is unknown or already finished. */
export async function cancelCommandRun(runId: string): Promise<CommandRunStatus> {
  return requestJSON<CommandRunStatus>(`/api/command-runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
  });
}

/** Subscribes to one command run via Server-Sent Events. The first event
 *  carries the current snapshot; later events are pushed on output chunks and
 *  status transitions. The stream ends after the first terminal snapshot.
 *  Returns a disposer. `onError` fires on transport failure (the caller can
 *  fall back to polling). */
export function streamCommandRunStatus(
  runId: string,
  onUpdate: (status: CommandRunStatus) => void,
  onError: (error: unknown) => void,
): () => void {
  if (typeof EventSource === "undefined") {
    onError(new Error("EventSource unsupported"));
    return () => {};
  }

  const source = new EventSource(`/api/command-runs/${encodeURIComponent(runId)}/stream`);
  source.addEventListener("run", (event) => {
    try {
      onUpdate(JSON.parse((event as MessageEvent<string>).data) as CommandRunStatus);
    } catch (parseError) {
      onError(parseError);
    }
  });
  source.addEventListener("error", () => {
    // EventSource fires `error` on connection loss; report it so the caller
    // can fall back to polling. Do not auto-reconnect here: a terminal run
    // also closes the stream server-side, which surfaces as an error event.
    source.close();
    onError(new Error("command run stream disconnected"));
  });
  return () => source.close();
}

export async function uploadGraphFiles(graphPath: string, files: FileList | File[]): Promise<GraphFileUploadResponse> {
  const form = new FormData();
  for (const file of Array.from(files)) {
    form.append("files", file);
  }

  const response = await fetch(`/api/graphs/${encodeURIComponent(graphPath)}/files`, {
    method: "POST",
    body: form,
    headers: { Accept: "application/json" },
  });

  const payload = (await response.json()) as GraphFileUploadResponse & { error?: string };
  if (!response.ok) {
    throw new Error(payload.error ?? `${response.status} ${response.statusText}`);
  }

  return payload;
}
