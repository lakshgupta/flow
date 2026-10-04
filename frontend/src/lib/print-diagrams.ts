import { renderExcalidrawScene } from "./excalidraw-render";
import { renderMermaidDiagramSource } from "./mermaid";
import { splitMermaidTitle } from "./mermaid-title";

/**
 * Renders diagram code blocks (mermaid, excalidraw) into print-ready inline
 * SVG for PDF export. Each rendered diagram replaces its source fence at the
 * exact position it occupied in the document.
 */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function renderMermaidBlock(source: string, index: number): Promise<string | null> {
  try {
    // A committed title line must not reach mermaid, which only accepts pure
    // source syntax; the same rule runs in the editor block.
    const trimmed = splitMermaidTitle(source).source.trim();
    if (trimmed === "") return null;
    const { svg } = await renderMermaidDiagramSource(trimmed, `flow-print-mermaid-${index}`);
    return `<div class="print-diagram print-diagram-mermaid"><div class="flow-mermaid-diagram flow-mermaid-diagram-ready">${svg}</div></div>`;
  } catch {
    // Rendering failed — keep the fenced source in the PDF rather than nothing.
    return null;
  }
}

async function renderExcalidrawBlock(sceneText: string): Promise<string | null> {
  try {
    const rendered = await renderExcalidrawScene(sceneText);
    if (rendered === null) return null;
    const caption =
      rendered.title !== ""
        ? `<figcaption class="print-diagram-caption">${escapeHtml(rendered.title)}</figcaption>`
        : "";
    return `<figure class="print-diagram print-diagram-excalidraw">${rendered.svg}${caption}</figure>`;
  } catch {
    return null;
  }
}

/**
 * Replace every mermaid/excalidraw code fence in the HTML with its rendered
 * diagram, preserving document order. Blocks that fail to render are left as
 * fenced source. Returns the transformed HTML.
 */
export async function renderPrintDiagrams(html: string): Promise<string> {
  if (!html.includes("language-mermaid") && !html.includes("language-excalidraw")) {
    return html;
  }

  if (typeof DOMParser === "undefined") return html;

  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, "text/html");

  const replacements: Array<{ node: Element; html: string }> = [];

  const mermaidBlocks = Array.from(doc.querySelectorAll("pre > code.language-mermaid"));
  await Promise.all(
    mermaidBlocks.map(async (code, index) => {
      const pre = code.parentElement;
      if (pre === null) return;
      const rendered = await renderMermaidBlock(code.textContent ?? "", index);
      if (rendered !== null) {
        replacements.push({ node: pre, html: rendered });
      }
    }),
  );

  const excalidrawBlocks = Array.from(doc.querySelectorAll("pre > code.language-excalidraw"));
  await Promise.all(
    excalidrawBlocks.map(async (code) => {
      const pre = code.parentElement;
      if (pre === null) return;
      const rendered = await renderExcalidrawBlock(code.textContent ?? "");
      if (rendered !== null) {
        replacements.push({ node: pre, html: rendered });
      }
    }),
  );

  for (const { node, html: replacement } of replacements) {
    node.outerHTML = replacement;
  }

  return doc.body.innerHTML;
}
