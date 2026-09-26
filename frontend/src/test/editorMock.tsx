import { useEffect, useImperativeHandle, useRef } from "react";
import type { MouseEvent as ReactMouseEvent, Ref } from "react";

import { markdownToHTML, parseFlowDateHref, parseFlowReferenceHref } from "../richText";
import { markdownToBlocks, type FlowBlock } from "../blockEditor/markdownCodec";
import type { InlineReference } from "../types";

/**
 * App-level test double for `RichTextEditor`.
 *
 * The real shell is Editor.js-backed and needs layout/selection APIs jsdom
 * lacks, so suites that render the whole app (or a document pane) substitute
 * this component. It implements the same observable contract the ProseKit
 * implementation had at the app boundary:
 *
 *   - the markdown `value` is rendered to HTML (so headings, links, emphasis
 *     and Flow wiki-style references are queryable),
 *   - clicking a Flow reference/date link invokes the matching callback,
 *   - typing emits `onChange(markdown)` (the raw contenteditable text, which is
 *     the markdown the storage layer persists),
 *   - `getMarkdown()` mirrors the shell's durability handle, and
 *   - `scrollToHeadingSlug` focuses the editor (TOC navigation).
 *
 * Component-level editor behavior (codec round-trips, debounced emits, echo
 * skipping) is covered by the real shell's own suite with a mocked Editor.js.
 */

export interface MockRichTextEditorHandle {
  getMarkdown: () => string;
  getBlocks: () => FlowBlock[];
  getDocText?: () => string;
  getSearchCount?: () => number;
}

interface MockRichTextEditorProps {
  value: string;
  /** Canonical block JSON the shell loads directly when present. */
  blocks?: FlowBlock[];
  onChange: (markdown: string, blocks: FlowBlock[]) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  inlineReferences?: InlineReference[];
  referenceLookupGraph?: string;
  onReferenceOpen?: (documentId: string, graphPath: string) => void;
  onDateOpen?: (date: string) => void;
  onAssetOpenInThread?: (assetHref: string, assetName: string, kind: "pdf" | "text") => void;
  scrollToHeadingSlug?: string | null;
  onScrollCompleted?: () => void;
  documentPath?: string;
  searchQuery?: string;
  searchIndex?: number;
  ref?: Ref<MockRichTextEditorHandle | null>;
}

export function RichTextEditor({
  value,
  blocks,
  onChange,
  ariaLabel,
  inlineReferences,
  onReferenceOpen,
  onDateOpen,
  scrollToHeadingSlug,
  onScrollCompleted,
  ref,
}: MockRichTextEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const markdownRef = useRef(value);
  const blocksRef = useRef<FlowBlock[]>(blocks ?? markdownToBlocks(value));

  // Render the external markdown into the host. While the host is focused the
  // user's own text wins (an autosave echo must not clobber live typing).
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (document.activeElement === host) {
      markdownRef.current = value;
      return;
    }
    host.innerHTML = markdownToHTML(value, inlineReferences);
    markdownRef.current = value;
  }, [value, inlineReferences]);

  // Sidebar TOC navigation: focus the editor at the requested heading.
  useEffect(() => {
    if (!scrollToHeadingSlug) return;
    hostRef.current?.focus();
    onScrollCompleted?.();
  }, [scrollToHeadingSlug, onScrollCompleted]);

  useImperativeHandle(
    ref,
    () => ({
      getMarkdown: () => {
        const text = markdownRef.current;
        // Mirror the real shell's trailing-newline convention (the ProseKit
        // serializer appended one and the CLI/diff consumers rely on it).
        return text === "" || text.endsWith("\n") ? text : `${text}\n`;
      },
      getBlocks: () => blocksRef.current,
      getDocText: () => hostRef.current?.textContent ?? "",
      getSearchCount: () => 0,
    }),
    [],
  );

  function handleClickCapture(event: ReactMouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement | null;
    const anchor = target?.closest?.("a");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const href = anchor.getAttribute("href") ?? "";

    const reference = parseFlowReferenceHref(href);
    if (reference) {
      event.preventDefault();
      onReferenceOpen?.(reference.documentId, reference.graphPath);
      return;
    }

    const date = parseFlowDateHref(href);
    if (date) {
      event.preventDefault();
      onDateOpen?.(date.date);
    }
  }

  return (
    <div
      ref={hostRef}
      aria-label={ariaLabel}
      role="textbox"
      tabIndex={0}
      contentEditable
      suppressContentEditableWarning
      onClickCapture={handleClickCapture}
      onInput={(event) => {
        const text = event.currentTarget.textContent ?? "";
        markdownRef.current = text;
        const nextBlocks = markdownToBlocks(text);
        blocksRef.current = nextBlocks;
        onChange(text, nextBlocks);
      }}
    />
  );
}
