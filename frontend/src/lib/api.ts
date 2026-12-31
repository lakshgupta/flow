import type { Backlink, CalendarDocumentResponse, DocumentSnapshot, GraphFileUploadResponse, GraphTreeResponse, GraphValidationResponse, PinnedPage, ReferenceTargetResponse, WorkspaceResponse, WorkspaceSnapshot } from "../types";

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
    throw responseError(response.status, message);
  }

  return (await response.json()) as T;
}

/**
 * An error from a failed request that keeps the HTTP status alongside the
 * message, so callers can react to a specific failure — a 409 conflict, for
 * example — instead of matching on message text.
 */
export type ResponseError = Error & { status?: number };

/** Fetch one page of pinned blocks, newest-created first. */
export async function loadPinnedPage(offset: number, limit: number): Promise<PinnedPage> {
  const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  return requestJSON<PinnedPage>(`/api/pins?${query.toString()}`);
}

/** Block ids pinned in one document, for the editor's Pin/Unpin menu state. */
export async function loadPinnedBlockIds(documentId: string): Promise<string[]> {
  const query = new URLSearchParams({ documentId });
  const response = await requestJSON<{ blockIds?: string[] }>(`/api/pins?${query.toString()}`);
  return response.blockIds ?? [];
}

/** Pin one block of a document. */
export async function pinBlock(documentId: string, blockId: string): Promise<void> {
  await requestJSON('/api/pins', {
    method: 'POST',
    body: JSON.stringify({ documentId, blockId }),
  });
}

/** Remove one pin. */
export async function unpinBlock(documentId: string, blockId: string): Promise<void> {
  const query = new URLSearchParams({ documentId, blockId });
  await requestJSON(`/api/pins?${query.toString()}`, { method: 'DELETE' });
}

function responseError(status: number, message: string): ResponseError {
  const error = new Error(message) as ResponseError;
  error.status = status;
  return error;
}

/**
 * isDocumentConflict reports whether a save was rejected because the copy it was
 * based on has already been superseded by another writer's commit (the store's
 * stale-base guard).
 *
 * It recognizes both transports: an HTTP 409 from the web UI, and the store's
 * conflict message when the failure came back through the desktop app's Wails
 * bindings, which drop the status and only carry the Go error string.
 */
export function isDocumentConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  if ((error as ResponseError).status === 409) {
    return true;
  }
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && message.includes(CONFLICT_MESSAGE_FRAGMENT);
}

/**
 * CONFLICT_MESSAGE_FRAGMENT is the stable part of the store's stale-base
 * conflict text (internal/store.StaleDocumentError). The desktop Wails bindings
 * reject with that string, so matching it is the only way to detect the
 * conflict there; HTTP responses also carry 409, which is checked first.
 */
const CONFLICT_MESSAGE_FRAGMENT = "document conflict";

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

/** Lightweight revision snapshots for open documents, used by the external
 *  change watcher without loading document bodies. */
export async function loadDocumentSnapshots(ids: string[]): Promise<DocumentSnapshot[]> {
  const unique = Array.from(new Set(ids.filter((id) => id.trim() !== "")));
  if (unique.length === 0) {
    return [];
  }
  const params = new URLSearchParams({ ids: unique.join(",") });
  return requestJSON<DocumentSnapshot[]>(`/api/document-snapshots?${params.toString()}`);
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

export async function loadBacklinks(documentId: string): Promise<Backlink[]> {
  const params = new URLSearchParams({ id: documentId });
  return requestJSON<Backlink[]>(`/api/backlinks?${params.toString()}`);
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
};

export function buildSearchRequestPath(filters: SearchFilters, limit: number): string {
  const params = new URLSearchParams();
  const q = filters.q.trim();

  if (q !== "") {
    params.set("q", q);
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
