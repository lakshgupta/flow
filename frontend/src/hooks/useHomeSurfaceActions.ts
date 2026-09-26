import {
  useCallback,
  useMemo,
} from "react";

import type { FlowBlock } from "../blockEditor/markdownCodec";
import type { HomeSurfaceProps } from "../components/HomeSurface";
import type { HomeFormState } from "../types";
import { useLatestRef } from "./useLatestRef";

type UseHomeSurfaceActionsArgs = {
  updateHomeFormField: (field: keyof HomeFormState, value: string) => void;
  updateHomeBlocks: (blocks: FlowBlock[]) => void;
  handleInlineReferenceOpen: (
    sourceDocumentId: string,
    documentId: string,
    graphPath: string,
    openMode: "center" | "right-rail",
  ) => Promise<void> | void;
  handleDateOpen: (date: string) => void;
  openAssetInThreadFromSource: (
    sourceDocumentId: string,
    graphPath: string,
    assetHref: string,
    assetName: string,
    kind: "pdf" | "text",
  ) => Promise<void> | void;
  setEditorScrollTarget: (target: string | null) => void;
  homeThreadDocumentId: string;
};

export function useHomeSurfaceActions({
  updateHomeFormField,
  updateHomeBlocks,
  handleInlineReferenceOpen,
  handleDateOpen,
  openAssetInThreadFromSource,
  setEditorScrollTarget,
  homeThreadDocumentId,
}: UseHomeSurfaceActionsArgs): HomeSurfaceProps["actions"] {
  const actionRefs = useLatestRef({
    updateHomeFormField,
    updateHomeBlocks,
    handleInlineReferenceOpen,
    handleDateOpen,
    openAssetInThreadFromSource,
    setEditorScrollTarget,
  });

  const handleHomeSurfaceFormFieldChange = useCallback((field: keyof HomeFormState, value: string) => {
    actionRefs.current.updateHomeFormField(field, value);
  }, []);

  const handleHomeSurfaceBlocksChange = useCallback((blocks: FlowBlock[]) => {
    actionRefs.current.updateHomeBlocks(blocks);
  }, []);

  const handleHomeSurfaceInlineReferenceOpen = useCallback((documentId: string, graphPath: string) => {
    void actionRefs.current.handleInlineReferenceOpen(homeThreadDocumentId, documentId, graphPath, "center");
  }, [homeThreadDocumentId]);

  const handleHomeSurfaceDateOpen = useCallback((date: string) => {
    actionRefs.current.handleDateOpen(date);
  }, []);

  const handleHomeSurfaceThreadAssetOpen = useCallback((assetHref: string, assetName: string, kind: "pdf" | "text") => {
    void actionRefs.current.openAssetInThreadFromSource(homeThreadDocumentId, "", assetHref, assetName, kind);
  }, [homeThreadDocumentId]);

  const handleHomeSurfaceClearEditorScrollTarget = useCallback(() => {
    actionRefs.current.setEditorScrollTarget(null);
  }, []);

  return useMemo(() => ({
    updateHomeFormField: handleHomeSurfaceFormFieldChange,
    updateHomeBlocks: handleHomeSurfaceBlocksChange,
    openInlineReference: handleHomeSurfaceInlineReferenceOpen,
    openDate: handleHomeSurfaceDateOpen,
    openThreadAsset: handleHomeSurfaceThreadAssetOpen,
    clearEditorScrollTarget: handleHomeSurfaceClearEditorScrollTarget,
  }), [
    handleHomeSurfaceBlocksChange,
    handleHomeSurfaceClearEditorScrollTarget,
    handleHomeSurfaceDateOpen,
    handleHomeSurfaceFormFieldChange,
    handleHomeSurfaceInlineReferenceOpen,
    handleHomeSurfaceThreadAssetOpen,
  ]);
}
