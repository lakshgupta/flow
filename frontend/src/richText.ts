import MarkdownIt from "markdown-it";
import markdownItAnchor from "markdown-it-anchor";
import markdownItKaTeX from "@traptitech/markdown-it-katex";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const COLLAPSED_TOKEN = "<!-- collapsed -->";

import { slugifyValue } from "./lib/docUtils";
import type { InlineReference } from "./types";

const INLINE_REFERENCE_PATTERN = /\[\[([^\[\]\n]+)\]\]/g;
const ESCAPED_INLINE_REFERENCE_PATTERN = /\\\[\\\[([^\[\]\n]+)\\\]\\\]/g;
const FLOW_REFERENCE_HASH_PREFIX = "#flow-reference?";
const FLOW_DATE_HASH_PREFIX = "#flow-date?";
const ISO_DATE_PATTERN = /\b(\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/g;
const EMPTY_PARAGRAPH_MARKUP = "<p><br></p>";
const EMPTY_PARAGRAPH_TEXT_PATTERN = /^[\s\u00A0\u200B\u2060\uFEFF]*$/;

const markdown = new MarkdownIt({
  breaks: true,
  html: true,
  linkify: true,
}).use(markdownItAnchor, {
  permalink: false, // don't add permalink symbols
  slugify: slugifyValue,
}).use(markdownItKaTeX, { throwOnError: false, output: 'mathml' });

const turndown = new TurndownService({
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  headingStyle: "atx",
});

turndown.use(gfm);
turndown.addRule("mathBlock", {
  filter(node: any) {
    return node instanceof Element && node.tagName === "DIV" && node.classList.contains("prosemirror-math-block");
  },
  replacement(_content: any, node: any) {
    if (!(node instanceof Element)) return "";
    const source = node.querySelector("code")?.textContent ?? "";
    return `\n\n$$${source}$$\n\n`;
  },
});
turndown.addRule("mathInline", {
  filter(node: any) {
    return node instanceof Element && node.tagName === "SPAN" && node.classList.contains("prosemirror-math-inline");
  },
  replacement(_content: any, node: any) {
    if (!(node instanceof Element)) return "";
    const source = node.querySelector("code")?.textContent ?? "";
    return `$${source}$`;
  },
});
turndown.addRule("emptyParagraph", {
  filter(node: any) {
    return node instanceof Element && isSemanticallyEmptyParagraph(node);
  },
  replacement(_content: any, node: any) {
    if (node instanceof Element && node.closest("li") !== null) {
      // An empty paragraph inside a list item must serialize as nothing.
      // Emitting the literal <p><br></p> markup here corrupts the markdown
      // with raw HTML: the blank list item becomes visible text on reload.
      return "";
    }
    return `\n\n${EMPTY_PARAGRAPH_MARKUP}\n\n`;
  },
});
turndown.addRule("flowDateLink", {
  filter(node: any) {
    if (!(node instanceof Element) || node.tagName !== "A") {
      return false;
    }
    return parseFlowDateHref(node.getAttribute("href") ?? "") !== null;
  },
  replacement(_content: any, node: any) {
    if (!(node instanceof Element)) {
      return "";
    }
    return parseFlowDateHref(node.getAttribute("href") ?? "")?.date ?? "";
  },
});
turndown.addRule("flowInlineReference", {
  filter(node: any) {
    if (!(node instanceof Element) || node.tagName !== "A") {
      return false;
    }

    return parseFlowReferenceHref(node.getAttribute("href") ?? "") !== null;
  },
  replacement(_content: any, node: any) {
    if (!(node instanceof Element)) {
      return "";
    }

    return parseFlowReferenceHref(node.getAttribute("href") ?? "")?.token ?? "";
  },
});
turndown.addRule("strikethrough", {
  filter(node: any) {
    return node instanceof Element && ["S", "STRIKE", "DEL"].includes(node.tagName);
  },
  replacement(content: any) {
    return content === "" ? "" : `~~${content}~~`;
  },
});
// Strip block-level wrappers inside table cells so GFM table rows stay on a
// single line.  Without this rule, default paragraph/heading/etc handlers
// append "\n\n" which breaks markdown-it's table parser on the next load.
turndown.addRule("tableCellBlock", {
  filter(node: any) {
    if (!(node instanceof Element)) return false;
    const tag = node.tagName;
    if (!["P", "H1", "H2", "H3", "H4", "H5", "H6"].includes(tag)) return false;
    return node.closest("td, th") !== null;
  },
  replacement(content: any) {
    return content.trim();
  },
});
// Strip paragraph wrappers inside list items.  The default paragraph handler
// appends "\n\n", which the list-item rule then re-indents into a stray
// whitespace-only line after every item (e.g. "- one\n    \n- two").  On
// reload those lines add visible vertical gaps to lists.
turndown.addRule("listItemParagraph", {
  filter(node: any) {
    if (!(node instanceof Element) || node.tagName !== "P") return false;
    return node.closest("li") !== null;
  },
  replacement(content: any) {
    return content.trim();
  },
});
// Persist list collapse state: prosekit renders every list item as
// li.prosemirror-flat-list carrying data-list-* attributes, but Turndown's
// default list-item rule drops them. Rather than reimplementing the li rule
// (nested-list indentation, ordered markers), collapsed items are stamped
// with a placeholder span before Turndown runs (see stampCollapseTokens);
// this rule emits the HTML comment token in the item's first line and the
// default li rule handles the rest. The import pass applyCollapsedListTokens
// converts the token back to data-list-collapsed on reload. The token is
// valid CommonMark, invisible when rendered, and inert in other tools (worst
// case: the item shows expanded).
turndown.addRule("collapsedToken", {
  filter(node: any) {
    return node instanceof Element && node.classList.contains("flow-collapsed-token");
  },
  replacement() {
    return `${COLLAPSED_TOKEN} `;
  },
});
turndown.addRule("mark", {
  filter: "mark",
  replacement(content: any) {
    return `<mark>${content}</mark>`;
  },
});
turndown.addRule("styledSpanColors", {
  filter(node: any) {
    if (!(node instanceof Element) || node.tagName !== "SPAN") {
      return false;
    }

    const textColor = extractTextColor(node);
    const backgroundColor = extractBackgroundColor(node);
    return textColor !== null || backgroundColor !== null;
  },
  replacement(content: any, node: any) {
    if (!(node instanceof Element)) {
      return content;
    }

    const attrs: string[] = [];
    const textColor = extractTextColor(node);
    if (textColor !== null) {
      attrs.push(`data-text-color="${escapeHTML(textColor)}"`);
      attrs.push(`style="${buildStyledSpanStyle(textColor, extractBackgroundColor(node))}"`);
    } else {
      const backgroundColor = extractBackgroundColor(node);
      if (backgroundColor !== null) {
        attrs.push(`data-background-color="${escapeHTML(backgroundColor)}"`);
        attrs.push(`style="${buildStyledSpanStyle(null, backgroundColor)}"`);
      }
    }

    if (textColor !== null && extractBackgroundColor(node) !== null) {
      const backgroundColor = extractBackgroundColor(node);
      attrs.length = 0;
      attrs.push(`data-text-color="${escapeHTML(textColor)}"`);
      attrs.push(`data-background-color="${escapeHTML(backgroundColor ?? "")}"`);
      attrs.push(`style="${buildStyledSpanStyle(textColor, backgroundColor)}"`);
    }

    return `<span ${attrs.join(" ")}>${content}</span>`;
  },
});

export function markdownToHTML(value: string, inlineReferences?: InlineReference[]): string {
  const normalizedValue = normalizeInlineReferenceTokens(value);
  if (normalizedValue.trim() === "") {
    return "<p></p>";
  }

  const html = markdown.render(renderResolvedInlineReferences(normalizedValue, inlineReferences));
  return linkifyDates(applyCollapsedListTokens(html));
}

export function editorHTMLToMarkdown(value: string): string {
  const normalizedHTML = stampCollapseTokens(normalizeEmptyParagraphMarkup(value));
  const normalized = normalizeMarkdownListSpacing(normalizeInlineReferenceTokens(turndown.turndown(normalizedHTML))).trim();
  if (normalized === "") {
    return "";
  }

  return `${normalized}\n`;
}

/**
 * Replace data-list-collapsed on each list item with a placeholder span that
 * the collapsedToken Turndown rule serializes as the persistence token. The
 * span goes into the item's first paragraph so the default li rule keeps
 * handling markers and nested-list indentation.
 */
function stampCollapseTokens(html: string): string {
  if (!html.includes("data-list-collapsed")) {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const item of Array.from(template.content.querySelectorAll("li[data-list-collapsed]"))) {
    if (!(item instanceof Element)) continue;
    const token = document.createElement("span");
    token.className = "flow-collapsed-token";
    // Turndown routes blank nodes (empty textContent) to its blank rule
    // without consulting custom rules, so the span needs a placeholder text
    // child. The collapsedToken rule discards the content and emits the
    // token, so the placeholder never reaches the output.
    token.textContent = "*";
    const firstParagraph = item.querySelector("p");
    if (firstParagraph !== null) {
      firstParagraph.insertBefore(token, firstParagraph.firstChild);
    } else {
      item.insertBefore(token, item.firstChild);
    }
    // The import pass leaves a leading space on the text after the removed
    // comment; trim it so token + text serialize with exactly one separating
    // space on every round-trip (byte-stable output).
    const next = token.nextSibling;
    if (next !== null && next.nodeType === Node.TEXT_NODE) {
      next.textContent = (next.textContent ?? "").replace(/^\s+/, "");
    }
  }
  return template.innerHTML;
}

function normalizeEmptyParagraphMarkup(value: string): string {
  if (typeof document !== "undefined") {
    const template = document.createElement("template");
    template.innerHTML = value;

    template.content.querySelectorAll("p").forEach((paragraph) => {
      if (isSemanticallyEmptyParagraph(paragraph)) {
        paragraph.innerHTML = "<br>";
      }
    });

    return template.innerHTML;
  }

  // ProseMirror may emit BR-only paragraphs with multiple <br> nodes; collapse
  // them to a stable representation to avoid growth across save/reload cycles.
  return value.replace(/<p>(?:\s*<br(?:\s[^>]*)?>\s*)+<\/p>/gi, EMPTY_PARAGRAPH_MARKUP);
}

function isSemanticallyEmptyParagraph(node: Element): boolean {
  if (node.tagName !== "P") {
    return false;
  }

  if (!isSemanticallyEmptyText(node.textContent)) {
    return false;
  }

  return Array.from(node.childNodes).every((child) => isSemanticallyEmptyChild(child));
}

function isSemanticallyEmptyChild(node: ChildNode): boolean {
  if (node.nodeType === Node.TEXT_NODE) {
    return isSemanticallyEmptyText(node.textContent);
  }

  if (!(node instanceof Element)) {
    return false;
  }

  if (node instanceof HTMLBRElement) {
    return true;
  }

  return isSemanticallyEmptyText(node.textContent) && Array.from(node.childNodes).every((child) => isSemanticallyEmptyChild(child));
}

function isSemanticallyEmptyText(value: string | null | undefined): boolean {
  return EMPTY_PARAGRAPH_TEXT_PATTERN.test(value ?? "");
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

function buildFlowReferenceHref(reference: InlineReference): string {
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
 * Convert the '<!-- collapsed -->' persistence token (see collapsedToken)
 * back into data-list-collapsed on the enclosing list item. Only a comment
 * in the item's first-line content position counts: the first node of the li
 * (markdown-it renders tight list items without <p> wrappers) or the first
 * node of the li's first <p> (loose lists). Anything else is left untouched.
 * The comment node is removed so it never renders.
 */
function applyCollapsedListTokens(html: string): string {
  if (!html.includes("collapsed")) {
    return html;
  }
  if (typeof document === "undefined") {
    return html;
  }
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const item of Array.from(template.content.querySelectorAll("li"))) {
    if (!(item instanceof Element)) continue;
    const firstParagraph = item.querySelector("p");
    if (consumeCollapsedComment(item) || (firstParagraph !== null && consumeCollapsedComment(firstParagraph))) {
      item.setAttribute("data-list-collapsed", "");
    }
  }
  return template.innerHTML;
}

/** Removes a leading collapsed comment node from `element`; true when one was removed. */
function consumeCollapsedComment(element: Element): boolean {
  // Skip whitespace-only text nodes (markdown-it's HTML output is pretty-printed).
  let node: ChildNode | null = element.firstChild;
  while (node !== null && node.nodeType === Node.TEXT_NODE && /^\s*$/.test(node.textContent ?? "")) {
    node = node.nextSibling;
  }
  if (node === null || node.nodeType !== Node.COMMENT_NODE) {
    return false;
  }
  if ((node.textContent ?? "").trim() !== "collapsed") {
    return false;
  }
  node.remove();
  return true;
}

function normalizeMarkdownListSpacing(value: string): string {
  const lines = value.split("\n");
  const normalizedLines: string[] = [];
  let openFence: "```" | "~~~" | null = null;

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1].startsWith("`") ? "```" : "~~~";
      if (openFence === null) {
        openFence = marker;
      } else if (openFence === marker) {
        openFence = null;
      }
      normalizedLines.push(line);
      continue;
    }

    if (openFence !== null) {
      normalizedLines.push(line);
      continue;
    }

    // Keep list indentation intact, but collapse excessive spacing after the marker
    // so repeated round-trips do not keep changing list line formatting.
    normalizedLines.push(line.replace(/^(\s*(?:>\s*)*)([-*+]|\d+[.)])\s{2,}(?=\S)/, "$1$2 "));
  }

  return normalizedLines.join("\n");
}

/** Wraps ISO date strings in rendered HTML as flow-date links. */
function linkifyDates(html: string): string {
  return html.replace(ISO_DATE_PATTERN, (match, date) => {
    const params = new URLSearchParams({ date });
    return `<a href="${FLOW_DATE_HASH_PREFIX}${params.toString()}" class="flow-date-link">${date}</a>`;
  });
}

function escapeHTML(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function extractTextColor(node: Element): string | null {
  const dataColor = node.getAttribute("data-text-color")?.trim() ?? "";
  if (dataColor !== "") {
    return dataColor;
  }

  const styleColor = node instanceof HTMLElement ? node.style.color.trim() : "";
  return styleColor !== "" && styleColor !== "inherit" ? styleColor : null;
}

function extractBackgroundColor(node: Element): string | null {
  const dataColor = node.getAttribute("data-background-color")?.trim() ?? "";
  if (dataColor !== "") {
    return dataColor;
  }

  const styleColor = node instanceof HTMLElement ? node.style.backgroundColor.trim() : "";
  return styleColor !== "" && styleColor !== "inherit" ? styleColor : null;
}

function buildStyledSpanStyle(textColor: string | null, backgroundColor: string | null): string {
  const parts: string[] = [];
  if (textColor !== null) {
    parts.push(`color: ${textColor};`);
  }
  if (backgroundColor !== null) {
    parts.push(`background-color: ${backgroundColor};`);
  }
  return parts.join(" ");
}
