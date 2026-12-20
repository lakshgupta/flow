import type { FlowBlock } from "../blockEditor/markdownCodec";
import type {
  DocumentFormState,
  DocumentResponse,
  HomeFormState,
  HomeResponse,
  NodeLink,
} from "../types";
import { normalizeHomeBodyForSave, parseEnv, splitList } from "./docUtils";

/**
 * Save gate: decide whether a save would actually change anything on the
 * server.
 *
 * Both layers of the save-only-on-change design meet here: the frontend skips
 * a dispatch only when the whole payload equals the last server-acknowledged
 * state (exact comparison — never a trimmed or heuristic approximation), and
 * the store independently skips writes whose columns match the row. Anything
 * uncomparable fails open to saving, so a user change can never be dropped by
 * a false "clean" verdict.
 */

/** Editable per-link context/relationship details keyed by node id — the same
 *  map the save payload reads when it builds outgoing links. */
export type LinkEditDetails = Record<string, { context: string; linkType: string }>;

/** Deep copy with object keys sorted, so two structurally equal values with
 *  different key insertion order produce the same string. */
function withSortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withSortedKeys);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = withSortedKeys(source[key]);
    }
    return sorted;
  }
  return value;
}

/** Canonical key for block-JSON *content* comparison.
 *
 *  `JSON.stringify` is literally faithful, which is wrong for this job in two
 *  ways, both of which made an untouched document read as changed:
 *
 *   - Editor.js stamps every block with an ephemeral `id` on serialize. A
 *     document imported from markdown has none; the same document after one
 *     editor save has one per block.
 *   - Block `data` key order is not stable between the store's JSON and the
 *     editor's re-serialization (`{level,text}` becomes `{text,level}`).
 *
 *  Either one alone made closing or expanding an unedited node dispatch a save
 *  — and, server-side, a full derived-index rebuild — with no character
 *  changed. The key drops the top-level block id and sorts keys, so only block
 *  type and data values decide. */
export function documentBlocksKey(blocks?: FlowBlock[]): string {
  if (blocks === undefined) return "";
  return JSON.stringify(blocks.map((block) => {
    const copy: Record<string, unknown> = { ...block };
    delete copy.id;
    return withSortedKeys(copy);
  }));
}

/** Content-only key: like {@link documentBlocksKey}, but also ignores the
 *  `flowBlock` tune (block id / creation time). Minting that metadata is not a
 *  content edit, so an untouched document must not look dirty just because the
 *  editor gave its blocks stable ids. */
export function documentBlocksContentKey(blocks?: FlowBlock[]): string {
  if (blocks === undefined) return "";
  return JSON.stringify(blocks.map((block) => {
    const copy: Record<string, unknown> = { ...block };
    delete copy.id;
    if (copy.tunes !== undefined && typeof copy.tunes === "object" && copy.tunes !== null) {
      const tunes = { ...(copy.tunes as Record<string, unknown>) };
      delete tunes.flowBlock;
      copy.tunes = Object.keys(tunes).length > 0 ? tunes : undefined;
    }
    return withSortedKeys(copy);
  }));
}

/** True when both sides carry block JSON and it differs. A side without blocks
 *  (a legacy/command document, or a document the API did not send blocks for)
 *  has no canonical block channel, so the markdown body remains the dirty
 *  signal — comparing it against derived blocks would report every such
 *  document as perpetually dirty and fire spurious saves. */
export function documentBlocksDiffer(left?: FlowBlock[], right?: FlowBlock[]): boolean {
  if (left === undefined || right === undefined) return false;
  return documentBlocksKey(left) !== documentBlocksKey(right);
}

/** Build the outgoing links exactly as the save payload does: ids from the
 *  form state, per-link context/relationships from the editable details with
 *  fallback to the stored link. Comparing this against the acknowledged links
 *  is what makes an unchanged links panel read as clean. */
export function buildPayloadLinks(
  doc: DocumentResponse,
  stateLinks: string,
  details: LinkEditDetails,
): NodeLink[] {
  const existingByNode = new Map((doc.links ?? []).map((link) => [link.node, link]));
  return splitList(stateLinks).map((id) => {
    const existing = existingByNode.get(id);
    const edit = details[id];
    const linkType = edit?.linkType ?? (existing?.relationships ?? []).join(",");
    return {
      node: id,
      context: edit?.context ?? existing?.context ?? "",
      relationships: splitList(linkType),
    };
  });
}

/** True when the document save payload built from `state` differs from the
 *  document the server last acknowledged. Covers every field the payload
 *  patches: title, description, graph, tags, status, color, body, blocks,
 *  outgoing links (ids + context + relationships), and — for command
 *  documents — name/run/env. Any uncomparable input returns true (save). */
export function documentPayloadDiffers(
  doc: DocumentResponse,
  state: DocumentFormState,
  linkDetails: LinkEditDetails,
): boolean {
  if (state.body !== doc.body) return true;
  if (documentBlocksDiffer(state.blocks, doc.blocks)) return true;
  if (state.title !== doc.title) return true;
  if (state.description !== doc.description) return true;
  if (state.tags !== (doc.tags ?? []).join("\n")) return true;
  if (state.status !== (doc.status ?? "")) return true;
  if (state.start !== (doc.start ?? "")) return true;
  if (state.due !== (doc.due ?? "")) return true;
  if (state.graph !== doc.graph) return true;
  if (state.color !== (doc.color ?? "")) return true;

  const payloadLinks = buildPayloadLinks(doc, state.links, linkDetails);
  const storedLinks = doc.links ?? [];
  if (payloadLinks.length !== storedLinks.length) return true;
  for (let index = 0; index < payloadLinks.length; index += 1) {
    const sent = payloadLinks[index];
    const stored = storedLinks[index];
    if (sent.node !== stored.node) return true;
    if ((sent.context ?? "") !== (stored.context ?? "")) return true;
    if ((sent.relationships ?? []).join("\n") !== (stored.relationships ?? []).join("\n")) return true;
  }

  // The payload carries command fields only for command documents.
  if (doc.type === "command") {
    if (state.name !== (doc.name ?? "")) return true;
    if (state.run !== (doc.run ?? "")) return true;
    let expectedEnv: Record<string, string>;
    try {
      expectedEnv = parseEnv(state.env);
    } catch {
      // Malformed env cannot be compared to the payload that would be sent;
      // save anyway so the existing validation error surfaces as before.
      return true;
    }
    const storedEnv = doc.env ?? {};
    const expectedKeys = Object.keys(expectedEnv);
    const storedKeys = Object.keys(storedEnv);
    if (expectedKeys.length !== storedKeys.length) return true;
    for (const key of expectedKeys) {
      if (expectedEnv[key] !== storedEnv[key]) return true;
    }
  }

  return false;
}

/** True when the home save payload built from `state` differs from the home
 *  document the server last acknowledged. The body is compared in the exact
 *  normalized form the payload sends; a missing baseline fails open. */
export function homePayloadDiffers(
  acknowledged: HomeResponse | undefined,
  state: HomeFormState,
): boolean {
  if (acknowledged === undefined) return true;
  if (state.title !== acknowledged.title) return true;
  if (state.description !== acknowledged.description) return true;
  if (normalizeHomeBodyForSave(state.body) !== acknowledged.body) return true;
  if (documentBlocksDiffer(state.blocks, acknowledged.blocks)) return true;
  return false;
}
