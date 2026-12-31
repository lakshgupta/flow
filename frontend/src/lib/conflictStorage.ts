import type { PendingConflict } from "../types";

const STORAGE_PREFIX = "flow.pending-conflicts.v1:";

export function pendingConflictStorageKey(workspacePath: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(workspacePath)}`;
}

function isPendingConflict(value: unknown): value is PendingConflict {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<PendingConflict>;
  if (candidate.kind !== "document" && candidate.kind !== "home") {
    return false;
  }
  if (typeof candidate.documentId !== "string" || candidate.documentId === "") {
    return false;
  }
  if (typeof candidate.title !== "string" || typeof candidate.externalRevision !== "number") {
    return false;
  }
  if (typeof candidate.localState !== "object" || candidate.localState === null) {
    return false;
  }
  if (candidate.kind === "home" && candidate.documentId !== "home") {
    return false;
  }
  return true;
}

export function loadPendingConflicts(workspacePath: string): Record<string, PendingConflict> {
  if (workspacePath === "") {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(pendingConflictStorageKey(workspacePath));
    if (raw === null || raw.trim() === "") {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      return {};
    }
    const result: Record<string, PendingConflict> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isPendingConflict(value) && value.documentId === key) {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function savePendingConflicts(workspacePath: string, conflicts: Record<string, PendingConflict>): void {
  if (workspacePath === "") {
    return;
  }
  const key = pendingConflictStorageKey(workspacePath);
  try {
    if (Object.keys(conflicts).length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(conflicts));
  } catch {
    // Storage can be full or disabled; conflict review still works in memory.
  }
}

export function clearPendingConflictsForWorkspace(workspacePath: string): void {
  if (workspacePath === "") {
    return;
  }
  try {
    window.localStorage.removeItem(pendingConflictStorageKey(workspacePath));
  } catch {
    // Ignore storage failures.
  }
}
