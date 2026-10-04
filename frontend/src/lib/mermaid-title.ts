/**
 * The Mermaid first-line-title rule.
 *
 * A mermaid diagram stores its title as the first line of its source, and a
 * real mermaid source always starts with a syntax directive (`graph`,
 * `flowchart`, `sequenceDiagram`, ...). So the rule is: the first line is a
 * title when it is non-empty and does not match a start directive.
 *
 * This is the convention the pre-Editor.js diagram section used — see the flow
 * record `development/20260730-004-FIX-mermaid-paste-title`, where the
 * directive guard was added so that a pasted source is never consumed as a
 * title. It lives here, instead of inside the print path, so the editor and
 * the PDF apply one rule and cannot drift apart.
 */

/** Diagram start directives, mirroring mermaid's own type detection. */
export const MERMAID_START_DIRECTIVE =
  /^(?:C4(?:Context|Container|Component|Dynamic|Deployment)|graph|flowchart|erDiagram|gitGraph|gantt|info|pie|quadrantChart|xychart(?:-beta)?|requirement(?:Diagram)?|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|journey|timeline|mindmap|kanban|sankey(?:-beta)?|packet(?:-beta)?|radar-beta|block(?:-beta)?|treeView-beta|architecture|ishikawa(?:-beta)?|venn-beta|treemap|wardley-beta)\b/i;

export type MermaidTitle = {
  /** The stored title, or `""` when the source has none. */
  title: string;
  /** The source with the title line removed — what mermaid can actually parse. */
  source: string;
};

/**
 * Split a stored source into its title and the remaining source. A source
 * without a title line is returned untouched, so callers that only render can
 * pass any valid source through.
 */
export function splitMermaidTitle(text: string): MermaidTitle {
  const newlineIndex = text.indexOf("\n");
  const firstLine = (newlineIndex === -1 ? text : text.slice(0, newlineIndex)).trim();
  if (firstLine === "" || MERMAID_START_DIRECTIVE.test(firstLine)) {
    return { title: "", source: text };
  }
  return {
    title: firstLine,
    source: newlineIndex === -1 ? "" : text.slice(newlineIndex + 1),
  };
}

/** A title is always stored as a single line, so any whitespace collapses. */
function normalizeTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}

/**
 * Store `title` as the first line of `source`, replacing or removing any title
 * already there. An empty title removes the line entirely, leaving the source
 * byte-identical to what it was before a title was ever set.
 *
 * The written source is the only thing callers need to persist: `splitMermaidTitle`
 * inverts this exactly, so a title can never change what renders.
 */
export function withMermaidTitle(source: string, title: string): string {
  const body = splitMermaidTitle(source).source;
  const normalized = normalizeTitle(title);
  if (normalized === "") return body;
  if (body.trim() === "") return normalized;
  return `${normalized}\n${body}`;
}
