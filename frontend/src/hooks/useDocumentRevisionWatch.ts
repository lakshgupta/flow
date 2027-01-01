import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";

import type { DocumentResponse, DocumentSnapshot, HomeFormState, HomeResponse, PendingConflict } from "../types";
import { clearPendingConflictsForWorkspace, loadPendingConflicts } from "../lib/conflictStorage";
import { loadDocumentSnapshots } from "../lib/api";
import { useLatestRef } from "./useLatestRef";

// How often the UI checks open document revisions for external changes.
const DOCUMENT_WATCH_INTERVAL_MS = 1500;

export type DocumentRevisionWatchArgs = {
  workspacePath: string;
  watchedWorkspacePathRef: RefObject<string>;
  knownDocumentRevisionsRef: RefObject<Map<string, number>>;
  homeRevisionRef: RefObject<number>;
  homeAcknowledgedRef: RefObject<HomeResponse | undefined>;
  pendingConflictsRef: RefObject<Record<string, PendingConflict>>;
  setPendingConflicts: Dispatch<SetStateAction<Record<string, PendingConflict>>>;
  homeFormStateRef: RefObject<HomeFormState>;
  setHomeFormState: Dispatch<SetStateAction<HomeFormState>>;
  documentSavePromiseRef: RefObject<Promise<void> | null>;
  homeSavePromiseRef: RefObject<Promise<void> | null>;
  selectedDocumentRef: RefObject<DocumentResponse | null>;
  threadDocumentsByIdRef: RefObject<Record<string, DocumentResponse>>;
  onSnapshot: (snapshot: DocumentSnapshot) => Promise<void>;
};

/**
 * Watches every open document (Home, the selected document, thread panels, and
 * documents waiting on a conflict) for external revisions.
 *
 * On mount and on workspace change it restores saved conflicts and resets the
 * revision markers. The poll then asks for small snapshots only; a snapshot
 * that moved calls `onSnapshot`, which decides between reload and conflict.
 * The poll pauses in hidden tabs and runs at a quarter rate in unfocused
 * windows. The visibility and focus handlers poll at once.
 */
export function useDocumentRevisionWatch({
  workspacePath,
  watchedWorkspacePathRef,
  knownDocumentRevisionsRef,
  homeRevisionRef,
  homeAcknowledgedRef,
  pendingConflictsRef,
  setPendingConflicts,
  homeFormStateRef,
  setHomeFormState,
  documentSavePromiseRef,
  homeSavePromiseRef,
  selectedDocumentRef,
  threadDocumentsByIdRef,
  onSnapshot,
}: DocumentRevisionWatchArgs): void {
  const onSnapshotRef = useLatestRef(onSnapshot);

  useEffect(() => {
    const previousWorkspacePath = watchedWorkspacePathRef.current;
    watchedWorkspacePathRef.current = workspacePath;
    if (previousWorkspacePath !== "" && previousWorkspacePath !== workspacePath) {
      clearPendingConflictsForWorkspace(previousWorkspacePath);
    }
    knownDocumentRevisionsRef.current = new Map();
    homeRevisionRef.current = 0;
    homeAcknowledgedRef.current = undefined;
    const restoredConflicts = loadPendingConflicts(workspacePath);
    pendingConflictsRef.current = restoredConflicts;
    setPendingConflicts(restoredConflicts);
    for (const conflict of Object.values(restoredConflicts)) {
      if (conflict.kind === "document" && conflict.serverDocument !== undefined) {
        const revision = conflict.serverDocument.revision ?? conflict.externalRevision;
        if (revision > 0) {
          knownDocumentRevisionsRef.current.set(conflict.documentId, revision);
        }
      }
      if (conflict.kind === "home") {
        homeFormStateRef.current = conflict.localState;
        setHomeFormState(conflict.localState);
      }
    }
    if (workspacePath === "") {
      return;
    }

    let cancelled = false;
    let polling = false;
    let unfocusedTicks = 0;
    const pollOpenDocuments = async () => {
      // Skip ticks while the tab is hidden: nobody sees the open documents,
      // and the visibility handler polls at once when the tab returns.
      if (cancelled || polling || document.visibilityState === "hidden") {
        return;
      }
      // An unfocused window checks only every fourth tick (about 6 s); the
      // focus handler polls at once when the window is focused again.
      if (!document.hasFocus()) {
        unfocusedTicks += 1;
        if (unfocusedTicks < 4) {
          return;
        }
        unfocusedTicks = 0;
      } else {
        unfocusedTicks = 0;
      }
      if (documentSavePromiseRef.current !== null || homeSavePromiseRef.current !== null) {
        return;
      }
      const ids = ["home"];
      const selected = selectedDocumentRef.current;
      if (selected !== null) {
        ids.push(selected.id);
      }
      for (const id of Object.keys(threadDocumentsByIdRef.current)) {
        if (id !== "home") {
          ids.push(id);
        }
      }
      for (const id of Object.keys(pendingConflictsRef.current)) {
        ids.push(id);
      }
      if (ids.length === 0) {
        return;
      }
      polling = true;
      try {
        const snapshots = await loadDocumentSnapshots(ids);
        if (cancelled) {
          return;
        }
        for (const snapshot of snapshots) {
          if (cancelled) {
            return;
          }
          if (documentSavePromiseRef.current !== null || homeSavePromiseRef.current !== null) {
            return;
          }
          await onSnapshotRef.current(snapshot);
        }
      } catch {
        // Revision polling is best-effort; the next tick retries.
      } finally {
        polling = false;
      }
    };
    const timer = window.setInterval(() => {
      void pollOpenDocuments();
    }, DOCUMENT_WATCH_INTERVAL_MS);
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "visible") {
        void pollOpenDocuments();
      }
    };
    const handleWindowFocus = (): void => {
      void pollOpenDocuments();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleWindowFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleWindowFocus);
    };
    // The refs are stable objects; only a workspace change restarts the watch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath]);
}
