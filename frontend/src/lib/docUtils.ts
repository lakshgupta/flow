import type {
  CreateDocumentPayload,
  DocumentFormState,
  DocumentResponse,
  GraphCreateType,
  HomeFormState,
  HomeResponse,
} from "../types";

export const emptyDocumentFormState: DocumentFormState = {
  title: "",
  graph: "",
  tags: "",
  description: "",
  body: "",
  status: "",
  links: "",
  name: "",
  env: "",
  run: "",
  color: "",
};

export const emptyHomeFormState: HomeFormState = {
  title: "Home",
  description: "",
  body: "",
};

const HOME_EMPTY_PARAGRAPH_PATTERN = /^(?:\s*<p><br><\/p>\s*)+$/;

export function normalizeHomeBodyForSave(body: string): string {
  const normalized = body.trim();
  if (normalized.length === 0 || HOME_EMPTY_PARAGRAPH_PATTERN.test(normalized)) {
    return "";
  }
  return body;
}

export function formatDocumentType(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function isDocumentBodyChangeMeaningful(oldBody: string, newBody: string): boolean {
  const oldNormalized = oldBody.trim();
  const newNormalized = newBody.trim();
  if (oldNormalized !== newNormalized) return true;
  if (oldBody.length === newBody.length) return false;
  return oldBody.endsWith("\n") !== newBody.endsWith("\n");
}

function pathSegments(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

export function fileNameFromPath(path: string): string {
  const parts = pathSegments(path);
  return parts[parts.length - 1] ?? path;
}

function featureSlugFromGraphPath(graphPath: string): string {
  return pathSegments(graphPath)[0] ?? graphPath;
}

export function slugifyValue(value: string): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return normalized === "" ? "item" : normalized;
}

export function headingIdFromText(text: string): string {
  return slugifyValue(text);
}

export function headingDisplayText(value: string): string {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\[\]\n]+)\]\]/g, "$1")
    .replace(/(\*\*\*|\*\*|___|__)(?=\S)(.*?)\1/g, "$2")
    .replace(/(?<![\w\\])([*_])(?=\S)(.*?)\1(?!\w)/g, "$2")
    .replace(/~~(?=\S)(.*?)~~/g, "$1")
    .replace(/(`+)([^`]*?)\1/g, "$2")
    .replace(/\\([\\`*_{}[\]()#+.!~-])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

// commandBodyParts splits a command-node body at the reserved "## Output"
// heading, mirroring the backend's SplitOutputSection: taskfile is the YAML
// code block content; outputRaw keeps the raw text after the heading line.
export function commandBodyParts(body: string): { taskfile: string; outputRaw: string; hasOutput: boolean } {
  const lines = body.split("\n");
  
  // Find the YAML code block
  let yamlStart = -1;
  let yamlEnd = -1;
  let inYamlBlock = false;
  
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "```yaml" || trimmed === "```") {
      if (!inYamlBlock) {
        yamlStart = i + 1;
        inYamlBlock = true;
      } else {
        yamlEnd = i;
        break;
      }
    }
  }
  
  // Find the ## Output heading
  let outputIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "## Output") {
      outputIndex = i;
      break;
    }
  }
  
  const taskfile = yamlStart >= 0 && yamlEnd >= 0
    ? lines.slice(yamlStart, yamlEnd).join("\n")
    : "";
  
  if (outputIndex >= 0) {
    return {
      taskfile,
      outputRaw: lines.slice(outputIndex + 1).join("\n"),
      hasOutput: true,
    };
  }
  
  return { taskfile, outputRaw: "", hasOutput: false };
}

// commandTaskfileSection returns only the Taskfile YAML part of a command
// node body: extracted from the YAML code block.
export function commandTaskfileSection(body: string): string {
  return commandBodyParts(body).taskfile;
}

// commandTaskfileSource resolves the Taskfile YAML source for a command-node
// body, mirroring the backend's ExtractTaskfileYAML: prefer the fenced code
// block inner content; otherwise treat the pre-Output body as raw YAML.
export function commandTaskfileSource(body: string): string {
  const { taskfile, hasOutput } = commandBodyParts(body);
  if (taskfile.trim() !== "") {
    return taskfile;
  }
  if (!hasOutput) {
    return body;
  }
  const headingIndex = body.indexOf("## Output");
  return headingIndex >= 0 ? body.slice(0, headingIndex) : body;
}

// commandTaskfileInSection returns the YAML code block section for editing.
// This is what the rich editor should show for command nodes.
export function commandTaskfileInSection(body: string): string {
  const taskfile = commandTaskfileSection(body);
  if (taskfile.trim() === "") {
    return "```yaml\n\n```";
  }
  return "```yaml\n" + taskfile + "\n```";
}

// commandOutputSection returns the persisted run output from a command node
// body: everything after the reserved "## Output" heading, or "" when the
// body has no Output section yet. Mirrors the backend's reserved delimiter.
export function commandOutputSection(body: string): string {
  const { outputRaw, hasOutput } = commandBodyParts(body);
  return hasOutput ? outputRaw.trim() : "";
}

// commandBodyWithTaskfile recomposes a command-node body from a new Taskfile
// YAML draft and the previous body, preserving the persisted Output section
// verbatim. The YAML is stored inside a fenced code block.
export function commandBodyWithTaskfile(taskfile: string, previousBody: string): string {
  const { outputRaw, hasOutput } = commandBodyParts(previousBody);
  
  // Build the YAML code block
  const yamlBlock = "```yaml\n" + taskfile + "\n```";
  
  if (!hasOutput) {
    return yamlBlock.trim();
  }
  
  return `${yamlBlock}\n\n## Output\n${outputRaw}`;
}

// commandBodyFromEditorDraft converts a Taskfile YAML editor draft (the
// fenced ```yaml block the command editors render) into the full command-node
// body to persist: the fenced YAML from the draft plus the previous body's
// persisted Output section, preserved verbatim so runs never wipe history.
// When the draft loses its fenced yaml block (e.g. the user deleted it mid
// edit), the previous YAML is kept so an in-progress edit cannot silently
// gut the runnable Taskfile, and the Output section is still preserved.
export function commandBodyFromEditorDraft(editorValue: string, previousBody: string): string {
  const draft = commandBodyParts(editorValue);
  const previousTaskfile = commandTaskfileSection(previousBody);
  const taskfile = draft.taskfile.trim() !== "" ? draft.taskfile : previousTaskfile;
  return commandBodyWithTaskfile(taskfile, previousBody);
}

// commandNodeStarterBody seeds new command nodes with a runnable Taskfile
// inside a YAML code block so the YAML is part of the document content.
export function commandNodeStarterBody(): string {
  return [
    "```yaml",
    "version: '3'",
    "",
    "tasks:",
    "  default:",
    "    desc: Say hello",
    "    cmds:",
    "      - echo \"Hello from your first task. Edit this Taskfile.\"",
    "```",
    "",
  ].join("\n");
}

// parseTaskfileYaml extracts task names and descriptions from a Taskfile YAML.
// This is a lightweight parser for the Flow Taskfile format (not a full YAML parser).
// It returns task entries with name and optional description. Task entries are
// the keys directly under "tasks:" (fixed two-space indent); any deeper key
// (cmds:, deps:, env:, …) belongs to a task's body and must never appear as a
// runnable task.
export function parseTaskfileYaml(yaml: string): Array<{ name: string; desc: string }> {
  const tasks: Array<{ name: string; desc: string }> = [];
  const lines = yaml.split("\n");
  let inTasks = false;
  let currentTaskName = "";
  let currentTaskDesc = "";

  const endTask = () => {
    if (currentTaskName) {
      tasks.push({ name: currentTaskName, desc: currentTaskDesc });
    }
    currentTaskName = "";
    currentTaskDesc = "";
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }

    // Detect the tasks section
    if (trimmed === "tasks:") {
      endTask();
      inTasks = true;
      continue;
    }

    if (!inTasks) continue;

    // Compute indentation width (spaces and tabs) for block-structure checks.
    const indent = line.length - line.trimStart().length;

    // A non-key line (list item, continuation, block scalar) belongs to the
    // current task body and never starts a task.
    const isKey = /^([a-zA-Z0-9_-]+):(?:\s|$)/.test(trimmed);

    // A key at a shallower level than a task entry (e.g. "version: '3'") ends
    // the tasks section entirely.
    if (inTasks && isKey && indent < 2) {
      endTask();
      inTasks = false;
      continue;
    }

    // A task entry is a key at exactly two spaces: "  taskname:". Deeper keys
    // ("    cmds:") and non-key lines are task body content.
    const taskMatch = isKey && indent === 2 ? trimmed.match(/^([a-zA-Z0-9_-]+):/) : null;
    if (taskMatch) {
      endTask();
      currentTaskName = taskMatch[1];
      currentTaskDesc = "";
      continue;
    }

    // Description is a deeper "desc: ..." key inside the current task body.
    const descMatch = trimmed.match(/^desc:\s*(.*)$/);
    if (descMatch && indent > 2 && currentTaskName) {
      currentTaskDesc = descMatch[1].trim();
      continue;
    }
  }

  endTask();
  return tasks;
}

export function createGraphDocumentPayload(type: GraphCreateType, graphPath: string, userFileName: string): CreateDocumentPayload {
  const baseName = fileNameFromPath(userFileName);
  const title = baseName
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const isoTimestamp = new Date().toISOString();
  const basePayload: CreateDocumentPayload = {
    type,
    featureSlug: featureSlugFromGraphPath(graphPath),
    fileName: userFileName,
    id: `${graphPath}/${userFileName}`,
    graph: graphPath,
    title,
    description: "",
    tags: [],
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp,
    body: "",
    links: [],
  };

  if (type === "task") {
    return { ...basePayload, status: "Ready" };
  }

  if (type === "command") {
    return {
      ...basePayload,
      name: userFileName,
      env: {},
      run: `echo "Describe ${title.toLowerCase()}"`,
      body: commandNodeStarterBody(),
    };
  }

  return basePayload;
}

export function joinList(values?: string[]): string {
  return (values ?? []).join("\n");
}

export function splitList(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

export function serializeEnv(env?: Record<string, string>): string {
  return Object.entries(env ?? {})
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function parseEnv(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of value.split("\n")) {
    const line = rawLine.trim();
    if (line === "") {
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex <= 0) {
      throw new Error(`Environment entries must use KEY=VALUE format: ${line}`);
    }

    const key = line.slice(0, separatorIndex).trim();
    const envValue = line.slice(separatorIndex + 1);
    if (key === "") {
      throw new Error(`Environment entries must use KEY=VALUE format: ${line}`);
    }

    result[key] = envValue;
  }

  return result;
}

export function createDocumentFormState(document: DocumentResponse | null): DocumentFormState {
  if (document === null) {
    return emptyDocumentFormState;
  }

  return {
    title: document.title,
    graph: document.graph,
    tags: joinList(document.tags),
    description: document.description,
    body: document.body,
    // Command bodies are Taskfile YAML, not rich text: the editor keeps using
    // the markdown path for them.
    blocks: document.type === "command" ? undefined : document.blocks,
    status: document.status ?? "",
    links: joinList((document.links ?? []).map((link) => link.node)),
    name: document.name ?? "",
    env: serializeEnv(document.env),
    run: document.run ?? "",
    color: document.color ?? "",
  };
}

export function createHomeFormState(home: HomeResponse | null): HomeFormState {
  if (home === null) {
    return emptyHomeFormState;
  }

  return {
    title: home.title,
    description: home.description,
    body: home.body,
    blocks: home.blocks,
  };
}

export function generateTOC(markdownText: string): Array<{ level: number; text: string; id: string }> {
  const lines = markdownText.split("\n");
  const toc: Array<{ level: number; text: string; id: string }> = [];
  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+)$/);
    if (match) {
      const level = match[1].length;
      const rawText = match[2].trim();
      const text = headingDisplayText(rawText);
      if (text === "") {
        continue;
      }
      toc.push({ level, text, id: headingIdFromText(rawText) });
    }
  }
  return toc;
}

export function isBodyLeadingHeadingDuplicated(body: string, title: string): boolean {
  if (typeof body !== "string" || typeof title !== "string") return false;
  const trimmedTitle = title.trim();
  if (trimmedTitle === "") return false;
  const lines = body.trimStart().split("\n");
  const first = lines[0]?.trim() ?? "";
  const match = first.match(/^#{1,6}\s+(.+)$/);
  if (!match) return false;
  const rawHeading = (match[2] ?? "").trim();
  if (rawHeading === "") return false;
  const headingText = headingDisplayText(rawHeading);
  return headingText.toLowerCase() === headingDisplayText(trimmedTitle).toLowerCase();
}

export function stripLeadingTitleHeading(body: string, title: string): string {
  if (typeof body !== "string" || typeof title !== "string") return body ?? "";
  if (!isBodyLeadingHeadingDuplicated(body, title)) return body;
  const lines = body.split("\n");
  // Find first non-empty line index
  let firstIdx = 0;
  while (firstIdx < lines.length && lines[firstIdx].trim() === "") firstIdx++;
  if (firstIdx >= lines.length) return body;
  lines.splice(firstIdx, 1);
  // Also remove a single following empty line to avoid double gap
  if (lines[firstIdx]?.trim() === "") lines.splice(firstIdx, 1);
  return lines.join("\n");
}
