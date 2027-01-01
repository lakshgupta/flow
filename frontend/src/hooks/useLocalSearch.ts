import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { RichTextEditorHandle } from "../components/editor/RichTextEditor";

// The document id the Home surface uses in the thread stack.
const HOME_THREAD_DOCUMENT_ID = "home";

export type LocalSearchArgs = {
  /** Changes when the visible document or its saved content changes. */
  documentKey: string;
  activeThreadDocumentId: string;
  isCenterDocumentOpen: boolean;
  isThreadStackOpen: boolean;
  isHomeVisible: boolean;
  threadStackRef: RefObject<HTMLDivElement | null>;
  /** The Home editor on screen (center surface or open right-rail Home tab). */
  activeHomeEditorRef: () => RefObject<RichTextEditorHandle | null>;
  centerDocumentEditorRef: RefObject<RichTextEditorHandle | null>;
  formBody: string;
  homeBody: string;
};

export type LocalSearchState = {
  open: boolean;
  setOpen: (open: boolean) => void;
  query: string;
  setQuery: (value: string) => void;
  matchCount: number;
  currentIndex: number;
  prev: () => void;
  next: () => void;
  close: () => void;
  rootRef: RefObject<HTMLDivElement | null>;
  /** Query handed to the editor for its own in-editor highlight pass. */
  editorSearchQuery: string;
  /** Current index in the editor's own match list (-1 when the DOM owns it). */
  editorLocalSearchIndex: number;
};

/**
 * Local "find in page" state for the open document or thread stack.
 *
 * DOM text nodes get `<mark class="local-search-match">` wrappers (bounded to
 * 1000 marks and 8000 text nodes); editable editors highlight themselves and
 * report their count, which the effect reconciles with the visible marks.
 */
export function useLocalSearch({
  documentKey,
  activeThreadDocumentId,
  isCenterDocumentOpen,
  isThreadStackOpen,
  isHomeVisible,
  threadStackRef,
  activeHomeEditorRef,
  centerDocumentEditorRef,
  formBody,
  homeBody,
}: LocalSearchArgs): LocalSearchState {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [count, setCount] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const marksRef = useRef<HTMLElement[]>([]);
  const domCountRef = useRef(0);

  const countMatches = useCallback((text: string, search: string): number => {
    const trimmed = search.trim();
    if (trimmed === "") return 0;
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      const regex = new RegExp(escaped, "gi");
      let c = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(text)) !== null) {
        c += 1;
        if (m[0].length === 0) regex.lastIndex += 1;
      }
      return c;
    } catch {
      return 0;
    }
  }, []);

  const clearLocalSearchHighlights = useCallback(() => {
    for (const mark of marksRef.current) {
      const parent = mark.parentNode;
      if (parent !== null) {
        parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
        parent.normalize();
      }
    }
    marksRef.current = [];
  }, []);

  const highlightLocalSearch = useCallback((container: HTMLElement, search: string): number => {
    clearLocalSearchHighlights();
    const trimmed = search.trim();
    if (trimmed === "" || container == null) {
      return 0;
    }
    // Guard against single-char queries on large docs: limit walk to avoid
    // layout thrash. Single-char matches are noisy and extremely expensive.
    if (trimmed.length === 1) {
      return countMatches(container.textContent ?? "", trimmed);
    }
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let regex: RegExp;
    try {
      regex = new RegExp(escaped, "gi");
    } catch {
      return 0;
    }
    // Cap total highlighted nodes to prevent DOM explosion on huge docs.
    const MAX_HIGHLIGHTS = 1000;
    const MAX_TEXT_NODES = 8000;
    const walker = document.createTreeWalker(container, globalThis.NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = (node as Text).parentElement;
        if (parent === null) return globalThis.NodeFilter.FILTER_REJECT;
        const tag = parent.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || parent.closest("input, textarea") !== null) {
          return globalThis.NodeFilter.FILTER_REJECT;
        }
        // Skip the find bar itself so its input text is not highlighted as a match.
        if (parent.closest(".local-search-bar") !== null) {
          return globalThis.NodeFilter.FILTER_REJECT;
        }
        if ((node.textContent ?? "").trim() === "") return globalThis.NodeFilter.FILTER_REJECT;
        return globalThis.NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes: Text[] = [];
    let current: globalThis.Node | null;
    let walked = 0;
    while ((current = walker.nextNode()) !== null) {
      textNodes.push(current as Text);
      walked += 1;
      if (walked > MAX_TEXT_NODES) break;
    }
    let found = 0;
    const marks: HTMLElement[] = [];
    for (const textNode of textNodes) {
      if (found >= MAX_HIGHLIGHTS) break;
      const text = textNode.textContent ?? "";
      // Quick pre-check before regex to skip obvious non-matches
      if (!text.toLowerCase().includes(trimmed.toLowerCase())) continue;
      let match: RegExpExecArray | null;
      const frag = document.createDocumentFragment();
      let lastIndex = 0;
      let hasMatch = false;
      regex.lastIndex = 0;
      while ((match = regex.exec(text)) !== null) {
        hasMatch = true;
        const before = text.slice(lastIndex, match.index);
        if (before !== "") frag.appendChild(document.createTextNode(before));
        const mark = document.createElement("mark");
        mark.className = "local-search-match";
        mark.textContent = match[0];
        frag.appendChild(mark);
        marks.push(mark);
        found += 1;
        if (found >= MAX_HIGHLIGHTS) {
          // Truncate: spill remaining text as plain
          const remaining = text.slice(match.index + match[0].length);
          if (remaining !== "") frag.appendChild(document.createTextNode(remaining));
          lastIndex = text.length;
          break;
        }
        lastIndex = match.index + match[0].length;
        if (match[0].length === 0) regex.lastIndex += 1;
      }
      if (!hasMatch) continue;
      if (lastIndex < text.length) {
        const after = text.slice(lastIndex);
        if (after !== "") frag.appendChild(document.createTextNode(after));
      }
      textNode.parentNode?.replaceChild(frag, textNode);
    }
    marksRef.current = marks;
    return found;
  }, [clearLocalSearchHighlights, countMatches]);

  const setLocalSearchCurrent = useCallback((nextIndex: number) => {
    const marks = marksRef.current;
    for (const m of marks) m.classList.remove("local-search-match-current");
    if (marks.length === 0) return;
    const clamped = ((nextIndex % marks.length) + marks.length) % marks.length;
    const current = marks[clamped];
    current.classList.add("local-search-match-current");
    current.scrollIntoView({ block: "center", behavior: "smooth" });
  }, []);

  const handleQueryChange = useCallback((value: string) => {
    setQuery(value);
    setIndex(0);
  }, []);

  const handlePrev = useCallback(() => {
    setIndex((prev) => {
      if (count === 0) return prev;
      const next = (prev - 1 + count) % count;
      setLocalSearchCurrent(next);
      return next;
    });
  }, [count, setLocalSearchCurrent]);

  const handleNext = useCallback(() => {
    setIndex((prev) => {
      if (count === 0) return prev;
      const next = (prev + 1) % count;
      setLocalSearchCurrent(next);
      return next;
    });
  }, [count, setLocalSearchCurrent]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    clearLocalSearchHighlights();
    setCount(0);
    setIndex(0);
  }, [clearLocalSearchHighlights]);

  // Highlight matches. Re-run when the visible document/thread body changes so
  // highlights stay in sync after switching nodes or streaming in new markdown.
  useEffect(() => {
    const container = rootRef.current;
    if (container == null) return;
    if (!open || query.trim() === "") {
      clearLocalSearchHighlights();
      domCountRef.current = 0;
      setCount(0);
      setIndex(0);
      return;
    }
    // Debounce heavy DOM walk: typing fires formState.body on every keystroke.
    // A short debounce prevents layout thrash while still feeling instant.
    let debounceTimer: number | undefined;
    let second: number | undefined;
    let frame: number | undefined;
    const isBodyOnlyChange = documentKey !== "";
    const debounceMs = isBodyOnlyChange && query.trim().length >= 2 ? 120 : 0;
    const run = () => {
      frame = requestAnimationFrame(() => {
        // Scope DOM highlights: for thread search use the whole thread stack (all panels),
        // for single node/Home use the active panel/home body only. This pass covers
        // every rendered surface, including read-only rendered-markdown panels;
        // editable bodies additionally highlight themselves via their own DOM pass.
        let domContainer: HTMLElement | null = container;
        if (isThreadStackOpen) {
          domContainer = threadStackRef.current ?? container.querySelector<HTMLElement>('[data-active="true"] .thread-panel-scroll') ?? container;
        } else if (isCenterDocumentOpen) {
          const activeScroll = container.querySelector<HTMLElement>('[data-active="true"] .thread-panel-scroll');
          if (activeScroll) domContainer = activeScroll;
        } else if (isHomeVisible) {
          const homeScroll = container.querySelector<HTMLElement>('.home-document-body');
          if (homeScroll) domContainer = homeScroll;
        }
        const domCount = domContainer ? highlightLocalSearch(domContainer, query) : 0;
        domCountRef.current = domCount;
        // Editable bodies highlight themselves in their own DOM pass; read the
        // authoritative count from the active editor after it has applied the
        // query in its own effect (next frame).
        const readEditorCount = (): number => {
          try {
            if (activeThreadDocumentId === HOME_THREAD_DOCUMENT_ID) {
              const c = (activeHomeEditorRef().current as { getSearchCount?: () => unknown } | null)?.getSearchCount?.();
              if (typeof c === "number") return c;
            } else if (isCenterDocumentOpen || isThreadStackOpen) {
              const c = (centerDocumentEditorRef.current as { getSearchCount?: () => unknown } | null)?.getSearchCount?.();
              if (typeof c === "number") return c;
            } else if (isHomeVisible) {
              const c = (activeHomeEditorRef().current as { getSearchCount?: () => unknown } | null)?.getSearchCount?.();
              if (typeof c === "number") return c;
            }
          } catch {}
          // Fallback while editor view is mounting
          let fallback = "";
          if (activeThreadDocumentId === HOME_THREAD_DOCUMENT_ID) fallback = homeBody;
          else if (isCenterDocumentOpen || isThreadStackOpen) fallback = formBody;
          else if (isHomeVisible) fallback = homeBody;
          return countMatches(fallback, query);
        };
        second = requestAnimationFrame(() => {
          // Use the authoritative decoration count when available; otherwise fallback.
          const editorCount = readEditorCount();
          // Reconcile by querying the actual rendered matches in the active container.
          let visibleCount: number | null = null;
          try {
            if (domContainer) visibleCount = domContainer.querySelectorAll(".local-search-match").length;
          } catch {}
          const total = visibleCount !== null && visibleCount > 0 ? visibleCount : domCount + editorCount;
          // Fallback: if visibleCount is 0 but we expect matches (e.g. editor not yet painted), use sum.
          const finalTotal = total === 0 ? domCount + editorCount : total;
          setCount(finalTotal);
          setIndex(0);
          setLocalSearchCurrent(0);
        });
      });
    };
    if (debounceMs > 0) {
      debounceTimer = window.setTimeout(run, debounceMs);
    } else {
      run();
    }
    return () => {
      if (debounceTimer !== undefined) window.clearTimeout(debounceTimer);
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (second !== undefined) cancelAnimationFrame(second);
    };
  }, [open, query, documentKey, formBody, homeBody, highlightLocalSearch, clearLocalSearchHighlights, setLocalSearchCurrent, countMatches, activeThreadDocumentId, isCenterDocumentOpen, isThreadStackOpen, isHomeVisible, threadStackRef, activeHomeEditorRef, centerDocumentEditorRef]);

  useEffect(() => {
    if (!open) {
      clearLocalSearchHighlights();
      setCount(0);
    }
  }, [open, clearLocalSearchHighlights]);

  useEffect(() => {
    if (count === 0) return;
    const domCount = domCountRef.current;
    if (index < domCount) {
      setLocalSearchCurrent(index);
    } else {
      // Focus is in editor; clear DOM current highlight
      for (const m of marksRef.current) m.classList.remove("local-search-match-current");
    }
  }, [index, count, setLocalSearchCurrent]);

  const editorLocalSearchIndex = useMemo(() => {
    const domCount = domCountRef.current;
    if (index < domCount) return -1;
    return index - domCount;
  }, [index, count]);

  const editorSearchQuery = open ? query : "";

  return {
    open,
    setOpen,
    query,
    setQuery: handleQueryChange,
    matchCount: count,
    currentIndex: index,
    prev: handlePrev,
    next: handleNext,
    close,
    rootRef,
    editorSearchQuery,
    editorLocalSearchIndex,
  };
}
