import MarkdownIt from "markdown-it";
import markdownItAnchor from "markdown-it-anchor";
import markdownItKaTeX from "@traptitech/markdown-it-katex";

import { slugifyValue } from "./lib/docUtils";
import type { InlineReference } from "./types";

/**
 * Markdown → HTML rendering for read-only surfaces (RenderedMarkdown, PDF
 * export) plus the Flow link-href parsers shared by thread/panel click
 * handling.
 *
 * This module used to also host the ProseKit-era editor conversion pipeline
 * (editor HTML → markdown via Turndown, list-collapse token stamping, empty
 * paragraph normalization). That pipeline was replaced by the first-party
 * markdown↔block codec in `blockEditor/markdownCodec.ts` during the Editor.js
 * migration (design/20260919-001-FEAT-editorjs-migration); only what the
 * render paths still consume survives here.
 */

/**
 * The wiki-token form of a reference (`[[target]]`). Exported so the block
 * editor's resolve/de-resolve pass (`blockEditor/referenceLinks`) matches the
 * read-only renderer token for token.
 */
export const INLINE_REFERENCE_PATTERN = /\[\[([^\[\]\n]+)\]\]/g;
const ESCAPED_INLINE_REFERENCE_PATTERN = /\\\[\\\[([^\[\]\n]+)\\\]\\\]/g;
const FLOW_REFERENCE_HASH_PREFIX = "#flow-reference?";
const FLOW_DATE_HASH_PREFIX = "#flow-date?";
const ISO_DATE_PATTERN = /\b(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/g;

const markdown = new MarkdownIt({
  breaks: true,
  html: true,
  linkify: true,
}).use(markdownItAnchor, {
  permalink: false, // don't add permalink symbols
  slugify: slugifyValue,
}).use(markdownItKaTeX, { throwOnError: false, output: 'mathml' });

/** Render markdown to HTML for read-only viewers (not the editor). */
export function markdownToHTML(value: string, inlineReferences?: InlineReference[]): string {
  const normalizedValue = normalizeInlineReferenceTokens(value);
  if (normalizedValue.trim() === "") {
    return "<p></p>";
  }

  const html = markdown.render(renderResolvedInlineReferences(normalizedValue, inlineReferences));
  return linkifyDates(html);
}

export function parseFlowDateHref(href: string): { date: string } | null {
  const markerIndex = href.indexOf(FLOW_DATE_HASH_PREFIX);
  if (markerIndex < 0) {
    return null;
  }

  const query = href.slice(markerIndex + FLOW_DATE_HASH_PREFIX.length);
  const params = new URLSearchParams(query);
  const date = (params.get("date") ?? "").trim();
  if (!/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(date)) {
    return null;
  }

  return { date };
}

export function parseFlowReferenceHref(href: string): { documentId: string; graphPath: string; token: string } | null {
  const markerIndex = href.indexOf(FLOW_REFERENCE_HASH_PREFIX);
  if (markerIndex < 0) {
    return null;
  }

  const query = href.slice(markerIndex + FLOW_REFERENCE_HASH_PREFIX.length);
  const params = new URLSearchParams(query);
  const documentId = (params.get("target") ?? "").trim();
  const token = params.get("token") ?? "";
  if (documentId === "" || token === "") {
    return null;
  }

  return {
    documentId,
    graphPath: (params.get("graph") ?? "").trim(),
    token,
  };
}

export function parseFlowAssetHref(href: string): {
  href: string;
  path: string;
  name: string;
  isPDF: boolean;
  threadKind: "pdf" | "text" | null;
  isThreadViewable: boolean;
} | null {
  let parsed: URL
  try {
    parsed = new URL(href, "http://flow.local")
  } catch {
    return null
  }

  if (parsed.pathname !== "/api/files") {
    return null
  }

  const pathValue = (parsed.searchParams.get("path") ?? "").trim()
  if (pathValue === "") {
    return null
  }

  let decodedPath = pathValue
  try {
    decodedPath = decodeURIComponent(pathValue)
  } catch {
    // Keep original query value when URL decoding fails.
  }

  const segments = decodedPath.split("/")
  const name = segments.length > 0 ? (segments[segments.length - 1] || "attachment") : "attachment"
  const normalizedHref = `${parsed.pathname}${parsed.search}`
  const lowerName = name.toLowerCase()
  const isPDF = lowerName.endsWith(".pdf")
  const textThreadExtensions = new Set([
    ".txt", ".md", ".markdown", ".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs",
    ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".go", ".java", ".rb",
    ".rs", ".c", ".cc", ".cpp", ".h", ".hpp", ".cs", ".php", ".swift", ".kt", ".kts",
    ".sh", ".bash", ".zsh", ".fish", ".ps1", ".css", ".scss", ".less", ".html", ".xml",
    ".sql", ".csv", ".tsv", ".log",
  ])
  const extensionMatch = lowerName.match(/(\.[a-z0-9]+)$/)
  const hasTextExtension = extensionMatch !== null && textThreadExtensions.has(extensionMatch[1])
  const threadKind: "pdf" | "text" | null = isPDF ? "pdf" : hasTextExtension ? "text" : null

  return {
    href: normalizedHref,
    path: decodedPath,
    name,
    isPDF,
    threadKind,
    isThreadViewable: threadKind !== null,
  }
}

function renderResolvedInlineReferences(value: string, inlineReferences?: InlineReference[]): string {
  if ((inlineReferences?.length ?? 0) === 0) {
    return value;
  }

  const referencesByToken = new Map((inlineReferences ?? []).map((reference) => [reference.token, reference]));
  return value.replace(INLINE_REFERENCE_PATTERN, (match) => {
    const reference = referencesByToken.get(match);
    if (!reference) {
      return match;
    }

    return `<a href="${escapeHTML(buildFlowReferenceHref(reference))}">${escapeHTML(reference.targetTitle)}</a>`;
  });
}

/**
 * Canonical `#flow-reference?…` href for a resolved reference. Shared by the
 * read-only renderer and the editor's resolve pass so both produce the same
 * link the click handlers and `parseFlowReferenceHref` understand.
 */
export function buildFlowReferenceHref(reference: InlineReference): string {
  const params = new URLSearchParams();
  params.set("target", reference.targetId);
  if (reference.targetGraph.trim() !== "") {
    params.set("graph", reference.targetGraph);
  }
  params.set("token", reference.token);
  return `${FLOW_REFERENCE_HASH_PREFIX}${params.toString()}`;
}

function normalizeInlineReferenceTokens(value: string): string {
  return value.replace(ESCAPED_INLINE_REFERENCE_PATTERN, '[[$1]]');
}

/**
 * Wraps bare ISO date strings in rendered HTML as flow-date links.
 *
 * Anchors are skipped: a date entry the editor stored as a link already is one
 * (`[2026-12-05 18:30](#flow-date?…)`), and wrapping the date text inside it
 * would nest anchors and break the link.
 */
function linkifyDates(html: string): string {
  return html
    .split(/(<a\b[^>]*>[\s\S]*?<\/a>)/g)
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replace(ISO_DATE_PATTERN, (match, date) => {
        const params = new URLSearchParams({ date });
        return `<a href="${FLOW_DATE_HASH_PREFIX}${params.toString()}" class="flow-date-link">${date}</a>`;
      });
    })
    .join('');
}

function escapeHTML(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
