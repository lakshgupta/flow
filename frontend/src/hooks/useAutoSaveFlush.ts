import { useCallback, useEffect, useRef, type RefObject } from "react";

import type { DocumentFormState, DocumentResponse, HomeFormState } from "../types";
import { documentBlocksDiffer } from "../lib/saveGate";

// Autosave pacing: edits are persisted after a short idle debounce, and a
// maximum-gap guard forces a save even during continuous typing so a crash can
// only lose a bounded window of work.
const AUTO_SAVE_DEBOUNCE_MS = 400;
const AUTO_SAVE_MAX_GAP_MS = 4000;

export type AutoSaveDocumentOptions = {
  keepalive?: boolean;
  resolveConflict?: boolean;
  baseRevision?: number;
  baseUpdatedAt?: string;
  baseDocument?: DocumentResponse;
};

export type AutoSaveHomeOptions = {
  keepalive?: boolean;
  resolveConflict?: boolean;
  baseRevision?: number;
  baseUpdatedAt?: string;
};

export type AutoSaveFlushArgs = {
  selectedDocumentRef: RefObject<DocumentResponse | null>;
  formStateRef: RefObject<DocumentFormState>;
  homeFormStateRef: RefObject<HomeFormState>;
  threadDocumentsByIdRef: RefObject<Record<string, DocumentResponse>>;
  threadFormStatesRef: RefObject<Record<string, DocumentFormState>>;
  documentAutoSaveTimerRef: RefObject<number | undefined>;
  homeAutoSaveTimerRef: RefObject<number | undefined>;
  documentAutoSaveWorkRef: RefObject<Promise<void> | null>;
  homeAutoSaveWorkRef: RefObject<Promise<void> | null>;
  homeSavePromiseRef: RefObject<Promise<void> | null>;
  documentSavePromiseRef: RefObject<Promise<void> | null>;
  lastDocumentSaveAtRef: RefObject<number>;
  lastHomeSaveAtRef: RefObject<number>;
  pendingPanelSavesRef: RefObject<Set<string>>;
  hasPendingConflict: (documentId: string) => boolean;
  documentFormStateIsDirty: (doc: DocumentResponse, state: DocumentFormState) => boolean;
  syncDirtyThreadPanelEditors: () => string[];
  syncDocumentBodyFromActiveEditor: () => Promise<boolean>;
  syncDocumentBodyFromActiveEditorSync: () => boolean;
  syncHomeBodyFromEditor: () => Promise<boolean>;
  syncHomeBodyFromEditorSync: () => boolean;
  handleSaveDocument: (
    doc: DocumentResponse,
    state: DocumentFormState,
    options?: AutoSaveDocumentOptions,
  ) => Promise<void>;
  handleSaveHomeContent: (state: HomeFormState, options?: AutoSaveHomeOptions) => Promise<void>;
};

export type AutoSaveFlushState = {
  /** Flushes queued debounced saves immediately, for page-hide paths. */
  flushOnHideRef: RefObject<() => void>;
  /** Explicit flush for UI actions that must wait for pending saves. */
  flushAllPendingSaves: () => Promise<void>;
  scheduleDocumentAutoSave: () => void;
  scheduleHomeAutoSave: () => void;
};

/**
 * Debounced autosave scheduling and save flushing for the active document,
 * Home and open thread panels.
 *
 * Callbacks are stable and read the latest arguments through a ref, so the
 * parent can pass its freshly created save functions and refs every render.
 */
export function useAutoSaveFlush(args: AutoSaveFlushArgs): AutoSaveFlushState {
  const argsRef = useRef(args);
  argsRef.current = args;

  // Update every render so the callback always closes over current state/refs.
  const flushOnHideRef = useRef<() => void>(() => {});
  flushOnHideRef.current = () => {
    const {
      selectedDocumentRef,
      formStateRef,
      homeFormStateRef,
      threadDocumentsByIdRef,
      threadFormStatesRef,
      documentAutoSaveTimerRef,
      homeAutoSaveTimerRef,
      pendingPanelSavesRef,
      syncDirtyThreadPanelEditors,
      syncDocumentBodyFromActiveEditorSync,
      syncHomeBodyFromEditorSync,
      handleSaveDocument,
      handleSaveHomeContent,
    } = argsRef.current;
    const hasDocTimer = documentAutoSaveTimerRef.current !== undefined;
    const hasHomeTimer = homeAutoSaveTimerRef.current !== undefined;
    const pendingPanels = Array.from(pendingPanelSavesRef.current);
    // Collect live bodies from all thread editors that haven't yet propagated
    // via the debounced onChange. This catches the case where the user typed
    // and immediately hid/closed the tab before onChange fired.
    const dirtyPanelIds = syncDirtyThreadPanelEditors();
    const allPanelIdsToSave = new Set<string>([...pendingPanels, ...dirtyPanelIds]);
    if (!hasDocTimer && !hasHomeTimer && allPanelIdsToSave.size === 0) {
      return;
    }
    if (hasDocTimer) {
      window.clearTimeout(documentAutoSaveTimerRef.current);
      documentAutoSaveTimerRef.current = undefined;
    }
    if (hasHomeTimer) {
      window.clearTimeout(homeAutoSaveTimerRef.current);
      homeAutoSaveTimerRef.current = undefined;
    }
    // Page hide must dispatch synchronously, so the keepalive saves below read
    // the last snapshot instead of awaiting a fresh serialization.
    syncDocumentBodyFromActiveEditorSync();
    syncHomeBodyFromEditorSync();
    // Fire saves with keepalive so the requests survive unload. These skip the
    // save serialization on purpose so the newest content is dispatched first;
    // write ordering against a still-in-flight older save is strictly
    // best-effort at this point (loopback saves finish in ms, so the window is
    // tiny).
    if (hasDocTimer && selectedDocumentRef.current !== null) {
      void handleSaveDocument(selectedDocumentRef.current, formStateRef.current, { keepalive: true });
    }
    for (const panelId of allPanelIdsToSave) {
      pendingPanelSavesRef.current.delete(panelId);
      const doc = threadDocumentsByIdRef.current[panelId];
      const state = threadFormStatesRef.current[panelId];
      if (doc !== undefined && state !== undefined) {
        void handleSaveDocument(doc, state, { keepalive: true });
      }
    }
    if (hasHomeTimer) {
      void handleSaveHomeContent(homeFormStateRef.current, { keepalive: true });
    }
  };

  // Explicit flush for UI actions (expand, close, minimize, threads, etc.)
  // — ensures content is pushed to disk before the UI state changes,
  // and Saved only flashes after the file is actually written.
  const flushAllPendingSaves = useCallback(async (): Promise<void> => {
    const {
      selectedDocumentRef,
      formStateRef,
      homeFormStateRef,
      threadDocumentsByIdRef,
      threadFormStatesRef,
      documentAutoSaveTimerRef,
      homeAutoSaveTimerRef,
      documentAutoSaveWorkRef,
      homeAutoSaveWorkRef,
      homeSavePromiseRef,
      documentSavePromiseRef,
      pendingPanelSavesRef,
      documentFormStateIsDirty,
      syncDirtyThreadPanelEditors,
      syncDocumentBodyFromActiveEditor,
      syncHomeBodyFromEditor,
      handleSaveDocument,
      handleSaveHomeContent,
    } = argsRef.current;
    // Sync live bodies from all thread editors first (debounced onChange may not have fired)
    syncDirtyThreadPanelEditors();
    await syncDocumentBodyFromActiveEditor();
    await syncHomeBodyFromEditor();

    // A debounced autosave may already be running (its sync step or its
    // network save). Wait for it too, so a workspace switch cannot swap the
    // backend root while an old-workspace save is still in flight and let that
    // save land in the new workspace.
    const pendingAutoSaveWork = [homeAutoSaveWorkRef.current, documentAutoSaveWorkRef.current]
      .filter((work): work is Promise<void> => work !== null);
    const pendingHomeSave = homeSavePromiseRef.current;
    const pendingDocumentSave = documentSavePromiseRef.current;

    const promises: Promise<void>[] = [];
    if (documentAutoSaveTimerRef.current !== undefined) {
      window.clearTimeout(documentAutoSaveTimerRef.current);
      documentAutoSaveTimerRef.current = undefined;
    }
    if (homeAutoSaveTimerRef.current !== undefined) {
      window.clearTimeout(homeAutoSaveTimerRef.current);
      homeAutoSaveTimerRef.current = undefined;
      promises.push(handleSaveHomeContent(homeFormStateRef.current));
    }
    // The active document is dirty whenever its form state differs from the
    // last persisted document — including title/description/link edits that
    // never touch the body. Without this check, teardown paths (close,
    // expand, tab switch, move away) that rely on this flush would discard
    // edits made after the last autosave fired.
    const activeDoc = selectedDocumentRef.current;
    if (activeDoc !== null && documentFormStateIsDirty(activeDoc, formStateRef.current)) {
      promises.push(handleSaveDocument(activeDoc, formStateRef.current));
    }
    const pendingPanels = Array.from(pendingPanelSavesRef.current);
    // Also include any thread panels whose state.body differs from doc.body (dirty)
    const dirtyExtra: string[] = [];
    for (const [panelId, doc] of Object.entries(threadDocumentsByIdRef.current)) {
      const state = threadFormStatesRef.current[panelId];
      if (state && doc && (state.body !== doc.body || documentBlocksDiffer(state.blocks, doc.blocks)) && !pendingPanels.includes(panelId)) {
        dirtyExtra.push(panelId);
      }
      // Also if title/description/tags differ
      if (state && doc && (state.title !== doc.title || state.description !== doc.description || state.tags !== doc.tags?.join("\n"))) {
        if (!pendingPanels.includes(panelId) && !dirtyExtra.includes(panelId)) dirtyExtra.push(panelId);
      }
    }
    const allPanelIds = [...new Set([...pendingPanels, ...dirtyExtra])];
    for (const panelId of allPanelIds) {
      pendingPanelSavesRef.current.delete(panelId);
      const doc = threadDocumentsByIdRef.current[panelId];
      const state = threadFormStatesRef.current[panelId];
      if (doc !== undefined && state !== undefined) {
        promises.push(handleSaveDocument(doc, state));
      }
    }
    const awaited = new Set<Promise<void>>([...promises, ...pendingAutoSaveWork]);
    if (pendingHomeSave !== null) {
      awaited.add(pendingHomeSave);
    }
    if (pendingDocumentSave !== null) {
      awaited.add(pendingDocumentSave);
    }
    if (awaited.size > 0) {
      await Promise.all(awaited);
    }
  }, []);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "hidden") {
        flushOnHideRef.current();
      }
    }
    function handlePageHide() {
      flushOnHideRef.current();
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, []);

  const scheduleDocumentAutoSave = useCallback((): void => {
    const {
      selectedDocumentRef,
      formStateRef,
      documentAutoSaveTimerRef,
      documentAutoSaveWorkRef,
      lastDocumentSaveAtRef,
      hasPendingConflict,
      syncDocumentBodyFromActiveEditor,
      handleSaveDocument,
    } = argsRef.current;
    const activeDocumentID = selectedDocumentRef.current?.id ?? "";
    if (activeDocumentID !== "" && hasPendingConflict(activeDocumentID)) {
      if (documentAutoSaveTimerRef.current !== undefined) {
        window.clearTimeout(documentAutoSaveTimerRef.current);
        documentAutoSaveTimerRef.current = undefined;
      }
      return;
    }
    const now = Date.now();
    if (documentAutoSaveTimerRef.current !== undefined) {
      window.clearTimeout(documentAutoSaveTimerRef.current);
      documentAutoSaveTimerRef.current = undefined;
    }

    const fire = (): void => {
      documentAutoSaveTimerRef.current = undefined;
      if (selectedDocumentRef.current === null) {
        return;
      }
      // The editor emits markdown changes on a trailing timer, so read the
      // live editor (awaiting its serialization) before snapshotting: a
      // keystroke can precede this save closely enough that the sync getters
      // still hold the previous body.
      const work = (async () => {
        await syncDocumentBodyFromActiveEditor();
        lastDocumentSaveAtRef.current = Date.now();
        if (selectedDocumentRef.current !== null) {
          await handleSaveDocument(selectedDocumentRef.current, formStateRef.current);
        }
      })();
      documentAutoSaveWorkRef.current = work;
      const clear = () => {
        if (documentAutoSaveWorkRef.current === work) {
          documentAutoSaveWorkRef.current = null;
        }
      };
      void work.then(clear, clear);
    };

    if (now - lastDocumentSaveAtRef.current >= AUTO_SAVE_MAX_GAP_MS) {
      // Continuous-typing guard: persist now instead of waiting for a pause, so
      // the unsaved window stays bounded even when the user never stops typing.
      lastDocumentSaveAtRef.current = now;
      fire();
      return;
    }

    documentAutoSaveTimerRef.current = window.setTimeout(fire, AUTO_SAVE_DEBOUNCE_MS);
  }, []);

  const scheduleHomeAutoSave = useCallback((): void => {
    const {
      homeFormStateRef,
      homeAutoSaveTimerRef,
      homeAutoSaveWorkRef,
      lastHomeSaveAtRef,
      hasPendingConflict,
      syncHomeBodyFromEditor,
      handleSaveHomeContent,
    } = argsRef.current;
    if (hasPendingConflict("home")) {
      if (homeAutoSaveTimerRef.current !== undefined) {
        window.clearTimeout(homeAutoSaveTimerRef.current);
        homeAutoSaveTimerRef.current = undefined;
      }
      return;
    }
    const now = Date.now();
    if (homeAutoSaveTimerRef.current !== undefined) {
      window.clearTimeout(homeAutoSaveTimerRef.current);
      homeAutoSaveTimerRef.current = undefined;
    }

    const fire = (): void => {
      homeAutoSaveTimerRef.current = undefined;
      // Rich-text changes are emitted by the editor on a trailing callback.
      // Read the live editor (awaiting its serialization) before snapshotting
      // so Home autosave cannot send the previous body.
      const work = (async () => {
        await syncHomeBodyFromEditor();
        lastHomeSaveAtRef.current = Date.now();
        await handleSaveHomeContent(homeFormStateRef.current);
      })();
      homeAutoSaveWorkRef.current = work;
      const clear = () => {
        if (homeAutoSaveWorkRef.current === work) {
          homeAutoSaveWorkRef.current = null;
        }
      };
      void work.then(clear, clear);
    };

    if (now - lastHomeSaveAtRef.current >= AUTO_SAVE_MAX_GAP_MS) {
      lastHomeSaveAtRef.current = now;
      fire();
      return;
    }

    homeAutoSaveTimerRef.current = window.setTimeout(fire, AUTO_SAVE_DEBOUNCE_MS);
  }, []);

  return { flushOnHideRef, flushAllPendingSaves, scheduleDocumentAutoSave, scheduleHomeAutoSave };
}
