import type { FlowBlock } from './markdownCodec'

/**
 * Deep copy of stored block JSON.
 *
 * Editor.js keeps the data objects a block is initialised with and several
 * tools write into them in place (`nested-list` stores its style group on the
 * incoming object, checklist/toggle trees update flags). Passing stored blocks
 * straight to `Editor.js.render()` would therefore let editor mutations leak
 * into the app's block state, so the render boundary hands the editor its own
 * copy. The round-trip matches what is persisted, where data is plain JSON.
 */
export function cloneBlocks(blocks: FlowBlock[]): FlowBlock[] {
  return JSON.parse(JSON.stringify(blocks)) as FlowBlock[]
}
