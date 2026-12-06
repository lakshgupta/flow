import { describe, expect, it } from "vitest";
import type { FlowBlock } from "../blockEditor/markdownCodec";
import type { DocumentResponse, HomeResponse } from "../types";
import { createDocumentFormState, emptyHomeFormState } from "./docUtils";
import type { LinkEditDetails } from "./saveGate";
import { documentBlocksContentKey, documentPayloadDiffers, homePayloadDiffers } from "./saveGate";

const baseDoc: DocumentResponse = {
  id: "note-1",
  type: "note",
  featureSlug: "demo",
  graph: "demo",
  title: "Overview",
  description: "An overview",
  path: "content/demo/overview.md",
  tags: ["alpha", "beta"],
  body: "Overview body\n",
  status: "",
  links: [],
  color: "",
};

/** Same seeding `syncSelectedDocumentState` applies when a document loads. */
function linkDetailsFor(doc: DocumentResponse): LinkEditDetails {
  return Object.fromEntries(
    (doc.links ?? []).map((link) => [
      link.node,
      { context: link.context ?? "", linkType: (link.relationships ?? []).join(", ") },
    ]),
  );
}

function differs(doc: DocumentResponse, mutate?: (state: ReturnType<typeof createDocumentFormState>) => void): boolean {
  const state = createDocumentFormState(doc);
  mutate?.(state);
  return documentPayloadDiffers(doc, state, linkDetailsFor(doc));
}

describe("documentBlocksContentKey", () => {
  const content: FlowBlock[] = [
    { type: "paragraph", data: { text: "one" } },
    { type: "header", data: { level: 1, text: "two" } },
  ];

  it("ignores freshly minted flowBlock metadata", () => {
    const withMetadata = [
      { ...content[0], tunes: { flowBlock: { blockId: "a", createdAt: "2026-12-06T00:00:00Z" } } },
      { ...content[1], tunes: { flowBlock: { blockId: "b", createdAt: "2026-12-06T00:00:01Z" } } },
    ] as unknown as FlowBlock[];
    expect(documentBlocksContentKey(withMetadata)).toBe(documentBlocksContentKey(content));
  });

  it("still sees content changes and ignores only flowBlock metadata", () => {
    const withMetadata = [{ ...content[0], tunes: { flowBlock: { blockId: "a" }, note: "keep" } }] as unknown as FlowBlock[];
    expect(documentBlocksContentKey(withMetadata)).not.toBe(documentBlocksContentKey(content));
    expect(documentBlocksContentKey([{ ...content[0], data: { text: "edited" } }])).not.toBe(
      documentBlocksContentKey(content),
    );
  });
});

describe("documentPayloadDiffers", () => {
  it("reads a pristine document as clean", () => {
    expect(differs(baseDoc)).toBe(false);
  });

  it("reads every scalar payload field change as dirty", () => {
    expect(differs(baseDoc, (state) => { state.title = "Changed"; })).toBe(true);
    expect(differs(baseDoc, (state) => { state.description = "Changed"; })).toBe(true);
    expect(differs(baseDoc, (state) => { state.graph = "other"; })).toBe(true);
    expect(differs(baseDoc, (state) => { state.tags = "alpha"; })).toBe(true);
    expect(differs(baseDoc, (state) => { state.status = "Running"; })).toBe(true);
    expect(differs(baseDoc, (state) => { state.color = "rose"; })).toBe(true);
    expect(differs(baseDoc, (state) => { state.body = "Edited body\n"; })).toBe(true);
  });

  it("compares blocks only when both sides carry them", () => {
    const blocks: FlowBlock[] = [{ type: "paragraph", data: { text: "hi" } }];
    const withBlocks: DocumentResponse = { ...baseDoc, blocks };
    expect(differs(withBlocks)).toBe(false);
    expect(differs(withBlocks, (state) => {
      state.blocks = [{ type: "paragraph", data: { text: "edited" } }];
    })).toBe(true);
    expect(differs(withBlocks, (state) => {
      state.blocks = [{ type: "paragraph", data: { text: "hi" } }];
    })).toBe(false);

    // One-sided blocks: the body is the dirty signal, never the block channel.
    const noBlockChannel: DocumentResponse = { ...baseDoc };
    delete noBlockChannel.blocks;
    expect(differs(noBlockChannel, (state) => {
      state.blocks = [{ type: "paragraph", data: { text: "hi" } }];
    })).toBe(false);
    expect(differs(noBlockChannel, (state) => {
      state.blocks = [{ type: "paragraph", data: { text: "hi" } }];
      state.body = "Different body\n";
    })).toBe(true);
  });

  it("ignores Editor.js block ids, which are not content", () => {
    // The store keeps block JSON verbatim: a document imported from markdown
    // has no block ids, while the same document after one editor save has one
    // per block. Merely opening (and serializing) it must not read as dirty, or
    // closing/expanding an untouched node fires a save and a full index rebuild.
    const stored: FlowBlock[] = [
      { type: "paragraph", data: { text: "one" } },
      { type: "header", data: { level: 1, text: "two" } },
    ];
    const serialized = [
      { id: "caeS6__MbM", type: "paragraph", data: { text: "one" } },
      { id: "drX9lVKPqi", type: "header", data: { level: 1, text: "two" } },
    ] as unknown as FlowBlock[];

    const doc: DocumentResponse = { ...baseDoc, blocks: stored };
    expect(differs(doc, (state) => { state.blocks = serialized; })).toBe(false);

    // Block data key order is not stable between the store's JSON and the
    // editor's re-serialization, so order alone must not read as a change.
    const reordered = [
      { id: "A", type: "paragraph", data: { text: "one" } },
      { id: "B", type: "header", data: { text: "two", level: 1 } },
    ] as unknown as FlowBlock[];
    expect(differs(doc, (state) => { state.blocks = reordered; })).toBe(false);

    // Regenerated ids on every render stay clean too.
    const reSerialized = [
      { id: "ZZZZZZZZZZ", type: "paragraph", data: { text: "one" } },
      { id: "YYYYYYYYYY", type: "header", data: { level: 1, text: "two" } },
    ] as unknown as FlowBlock[];
    expect(differs(doc, (state) => { state.blocks = reSerialized; })).toBe(false);

    // Real content still reads as dirty: text, order, type, and count.
    expect(differs(doc, (state) => {
      state.blocks = [{ id: "A", type: "paragraph", data: { text: "edited" } }, serialized[1]!] as unknown as FlowBlock[];
    })).toBe(true);
    expect(differs(doc, (state) => {
      state.blocks = [serialized[1]!, serialized[0]!] as unknown as FlowBlock[];
    })).toBe(true);
    expect(differs(doc, (state) => { state.blocks = [serialized[0]!] as unknown as FlowBlock[]; })).toBe(true);
    const singleBlock: DocumentResponse = { ...baseDoc, blocks: [stored[0]!] };
    expect(differs(singleBlock, (state) => {
      state.blocks = [{ id: "A", type: "quote", data: { text: "one" } }] as unknown as FlowBlock[];
    })).toBe(true);
  });

  it("reads link edits of every kind as dirty and an untouched panel as clean", () => {
    const withLinks: DocumentResponse = {
      ...baseDoc,
      links: [
        { node: "a", context: "first", relationships: ["relates-to"] },
        { node: "b", context: "", relationships: [] },
      ],
    };
    // Pristine: form state seeded from the doc + details seeded from stored links.
    expect(differs(withLinks)).toBe(false);
    // Added id.
    expect(differs(withLinks, (state) => { state.links = "a\nb\nc"; })).toBe(true);
    // Removed id.
    expect(differs(withLinks, (state) => { state.links = "a"; })).toBe(true);
    // Reordered ids (the payload would persist the new order).
    expect(differs(withLinks, (state) => { state.links = "b\na"; })).toBe(true);
    // Context edit through the editable details, ids unchanged.
    expect(documentPayloadDiffers(
      withLinks,
      createDocumentFormState(withLinks),
      { a: { context: "edited", linkType: "relates-to" }, b: { context: "", linkType: "" } },
    )).toBe(true);
    // Relationship edit through the editable details.
    expect(documentPayloadDiffers(
      withLinks,
      createDocumentFormState(withLinks),
      { a: { context: "first", linkType: "conflicts-with" }, b: { context: "", linkType: "" } },
    )).toBe(true);
  });

  it("ignores command fields on non-command documents and compares them on commands", () => {
    expect(differs(baseDoc, (state) => { state.run = "make build"; })).toBe(false);
    expect(differs(baseDoc, (state) => { state.name = "other"; })).toBe(false);

    const command: DocumentResponse = {
      ...baseDoc,
      id: "cmd-1",
      type: "command",
      name: "build",
      run: "make build",
      env: { KEY: "value" },
      blocks: undefined,
    };
    const state = createDocumentFormState(command);
    expect(documentPayloadDiffers(command, state, {})).toBe(false);
    expect(documentPayloadDiffers(command, { ...state, run: "make test" }, {})).toBe(true);
    expect(documentPayloadDiffers(command, { ...state, name: "other" }, {})).toBe(true);
    expect(documentPayloadDiffers(command, { ...state, env: "KEY=other" }, {})).toBe(true);
    expect(documentPayloadDiffers(command, { ...state, env: "EXTRA=1" }, {})).toBe(true);
    // Same record, different textual formatting: the payload would be identical.
    expect(documentPayloadDiffers(command, { ...state, env: "KEY=value\n" }, {})).toBe(false);
    // Unparseable env fails open so the save path surfaces its validation error.
    expect(documentPayloadDiffers(command, { ...state, env: "NOT A PAIR" }, {})).toBe(true);
  });

  it("fails open when the document carries no acknowledged links", () => {
    const state = createDocumentFormState({ ...baseDoc, links: [{ node: "a" }] });
    const noLinkChannel: DocumentResponse = { ...baseDoc };
    delete noLinkChannel.blocks;
    delete noLinkChannel.links;
    expect(documentPayloadDiffers(noLinkChannel, state, {})).toBe(true);
  });
});

describe("homePayloadDiffers", () => {
  const acknowledged: HomeResponse = {
    id: "home",
    type: "home",
    title: "Home",
    description: "",
    path: "data/home.md",
    body: "Hello home",
    blocks: [{ type: "paragraph", data: { text: "Hello home" } }],
  };

  it("reads a pristine home form as clean and any field change as dirty", () => {
    const pristine = { title: "Home", description: "", body: "Hello home", blocks: acknowledged.blocks };
    expect(homePayloadDiffers(acknowledged, pristine)).toBe(false);
    expect(homePayloadDiffers(acknowledged, { ...pristine, title: "Renamed" })).toBe(true);
    expect(homePayloadDiffers(acknowledged, { ...pristine, description: "About" })).toBe(true);
    expect(homePayloadDiffers(acknowledged, { ...pristine, body: "Edited" })).toBe(true);
    expect(homePayloadDiffers(acknowledged, {
      ...pristine,
      blocks: [{ type: "paragraph", data: { text: "Edited" } }],
    })).toBe(true);
  });

  it("fails open without an acknowledged baseline", () => {
    expect(homePayloadDiffers(undefined, emptyHomeFormState)).toBe(true);
  });

  it("compares the body in the exact normalized form the payload sends", () => {
    const pristine = { title: acknowledged.title, description: acknowledged.description, body: "Hello home", blocks: acknowledged.blocks };
    // Payload body is normalizeHomeBodyForSave(state.body): empty paragraphs
    // serialize to the empty payload body.
    const storedEmpty: HomeResponse = { ...acknowledged, body: "" };
    expect(homePayloadDiffers(storedEmpty, { ...pristine, body: "" })).toBe(false);
    expect(homePayloadDiffers(storedEmpty, { ...pristine, body: "<p><br></p>" })).toBe(false);
    // A stored empty-paragraph body differs from what the payload would send,
    // so the normalization still goes through as a real change.
    const storedParagraphs: HomeResponse = { ...acknowledged, body: "<p><br></p>" };
    expect(homePayloadDiffers(storedParagraphs, { ...pristine, body: "<p><br></p>" })).toBe(true);
  });
});
