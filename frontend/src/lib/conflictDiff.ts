import type { DocumentFormState, DocumentResponse, HomeFormState, HomeResponse } from "../types";
import { createDocumentFormState, createHomeFormState } from "./docUtils";

export type ConflictFieldDiff = {
  label: string;
  local: string;
  external: string;
};

export type ConflictBodyLine = {
  kind: "same" | "removed" | "added";
  text: string;
};

export type ConflictDiff = {
  fields: ConflictFieldDiff[];
  bodyLines: ConflictBodyLine[];
  bodyChanged: boolean;
};

function splitBodyLines(body: string): string[] {
  return body.replace(/\r\n/g, "\n").split("\n");
}

function diffBodyLines(localBody: string, externalBody: string): ConflictBodyLine[] {
  const localLines = splitBodyLines(localBody);
  const externalLines = splitBodyLines(externalBody);
  let prefix = 0;
  while (prefix < localLines.length && prefix < externalLines.length && localLines[prefix] === externalLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < localLines.length - prefix &&
    suffix < externalLines.length - prefix &&
    localLines[localLines.length - 1 - suffix] === externalLines[externalLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const localMiddle = localLines.slice(prefix, localLines.length - suffix);
  const externalMiddle = externalLines.slice(prefix, externalLines.length - suffix);
  const result: ConflictBodyLine[] = [];
  for (let index = 0; index < prefix; index += 1) {
    result.push({ kind: "same", text: localLines[index] });
  }

  if (localMiddle.length * externalMiddle.length > 250_000) {
    for (const text of localMiddle) {
      result.push({ kind: "removed", text });
    }
    for (const text of externalMiddle) {
      result.push({ kind: "added", text });
    }
  } else {
    const rows = localMiddle.length + 1;
    const cols = externalMiddle.length + 1;
    const dp: Uint32Array[] = Array.from({ length: rows }, () => new Uint32Array(cols));
    for (let i = localMiddle.length - 1; i >= 0; i -= 1) {
      for (let j = externalMiddle.length - 1; j >= 0; j -= 1) {
        dp[i][j] = localMiddle[i] === externalMiddle[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < localMiddle.length && j < externalMiddle.length) {
      if (localMiddle[i] === externalMiddle[j]) {
        result.push({ kind: "same", text: localMiddle[i] });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        result.push({ kind: "removed", text: localMiddle[i] });
        i += 1;
      } else {
        result.push({ kind: "added", text: externalMiddle[j] });
        j += 1;
      }
    }
    while (i < localMiddle.length) {
      result.push({ kind: "removed", text: localMiddle[i] });
      i += 1;
    }
    while (j < externalMiddle.length) {
      result.push({ kind: "added", text: externalMiddle[j] });
      j += 1;
    }
  }

  for (let index = localLines.length - suffix; index < localLines.length; index += 1) {
    result.push({ kind: "same", text: localLines[index] });
  }
  return result;
}

function addField(fields: ConflictFieldDiff[], label: string, local: string, external: string): void {
  if (local !== external) {
    fields.push({ label, local, external });
  }
}

function buildDocumentFields(local: DocumentFormState, external: DocumentFormState): ConflictFieldDiff[] {
  const fields: ConflictFieldDiff[] = [];
  addField(fields, "Title", local.title, external.title);
  addField(fields, "Description", local.description, external.description);
  addField(fields, "Graph", local.graph, external.graph);
  addField(fields, "Tags", local.tags, external.tags);
  addField(fields, "Status", local.status, external.status);
  addField(fields, "Start", local.start, external.start);
  addField(fields, "Due", local.due, external.due);
  addField(fields, "Links", local.links, external.links);
  addField(fields, "Name", local.name, external.name);
  addField(fields, "Run", local.run, external.run);
  addField(fields, "Environment", local.env, external.env);
  addField(fields, "Color", local.color, external.color);
  return fields;
}

export function buildDocumentConflictDiff(
  local: DocumentFormState,
  external: DocumentResponse,
): ConflictDiff {
  const externalState = createDocumentFormState(external);
  return {
    fields: buildDocumentFields(local, externalState),
    bodyLines: diffBodyLines(local.body, externalState.body),
    bodyChanged: local.body !== externalState.body,
  };
}

export function buildHomeConflictDiff(
  local: HomeFormState,
  external: HomeResponse,
): ConflictDiff {
  const externalState = createHomeFormState(external);
  const fields: ConflictFieldDiff[] = [];
  addField(fields, "Title", local.title, externalState.title);
  addField(fields, "Description", local.description, externalState.description);
  return {
    fields,
    bodyLines: diffBodyLines(local.body, externalState.body),
    bodyChanged: local.body !== externalState.body,
  };
}
