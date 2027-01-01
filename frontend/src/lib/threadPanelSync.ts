import type { Dispatch, RefObject, SetStateAction } from "react";

import type { FlowBlock } from "../blockEditor/markdownCodec";
import type { DocumentFormState } from "../types";
import { documentBlocksKey } from "./saveGate";

type ThreadPanelEditor = {
  getMarkdown: () => string;
  getBlocks?: () => FlowBlock[];
};

export type SyncDirtyThreadPanelEditorsArgs = {
  threadPanelEditorsRef: RefObject<Map<string, ThreadPanelEditor>>;
  threadFormStatesRef: RefObject<Record<string, DocumentFormState>>;
  setThreadFormStates: Dispatch<SetStateAction<Record<string, DocumentFormState>>>;
  selectedDocumentIdRef: RefObject<string>;
  formStateRef: RefObject<DocumentFormState>;
  setFormState: Dispatch<SetStateAction<DocumentFormState>>;
};

/**
 * Pull live bodies and blocks from every thread panel editor that has not
 * yet propagated through the debounced onChange. Called by both flush paths
 * before they save; returns the panel ids whose state changed.
 */
export function syncDirtyThreadPanelEditors({
  threadPanelEditorsRef,
  threadFormStatesRef,
  setThreadFormStates,
  selectedDocumentIdRef,
  formStateRef,
  setFormState,
}: SyncDirtyThreadPanelEditorsArgs): string[] {
  const dirtyPanelIds: string[] = [];
  for (const [panelId, editor] of threadPanelEditorsRef.current.entries()) {
    try {
      const liveBody = editor.getMarkdown();
      const liveBlocks = editor.getBlocks?.();
      const state = threadFormStatesRef.current[panelId];
      const bodyChanged = typeof liveBody === "string" && liveBody !== state?.body;
      const blocksChanged = liveBlocks !== undefined && documentBlocksKey(liveBlocks) !== documentBlocksKey(state?.blocks);
      if (state !== undefined && (bodyChanged || blocksChanged)) {
        const next = { ...state, body: liveBody, ...(liveBlocks !== undefined ? { blocks: liveBlocks } : {}) };
        threadFormStatesRef.current = { ...threadFormStatesRef.current, [panelId]: next };
        setThreadFormStates(threadFormStatesRef.current);
        if (selectedDocumentIdRef.current === panelId) {
          formStateRef.current = next;
          setFormState(next);
        }
        dirtyPanelIds.push(panelId);
      }
    } catch {}
  }
  return dirtyPanelIds;
}
