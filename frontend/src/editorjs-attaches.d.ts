/**
 * `@editorjs/attaches` ships no type declarations (dist only). These are the
 * members the Flow attachment tool touches: the constructor options, the
 * `{ file, title }` payload, the upload/error callbacks, and the DOM nodes the
 * subclass reads.
 *
 * The adapter in `components/editor/blocktools/FlowAttachment.ts` depends on the
 * data setter accepting exactly `{ file, title }`, so the field names here are
 * part of the contract, not decoration.
 */
declare module '@editorjs/attaches' {
  import type { API, BlockTool, BlockToolConstructorOptions } from '@editorjs/editorjs'

  export interface AttachesFileData {
    url?: string
    name?: string
    extension?: string
    size?: number
    [field: string]: unknown
  }

  export interface AttachesToolData {
    file: AttachesFileData
    title?: string
  }

  export default class AttachesTool implements BlockTool {
    constructor(options: BlockToolConstructorOptions)

    api: API
    readOnly: boolean
    config: Record<string, unknown>
    nodes: {
      wrapper: HTMLElement
      button: HTMLElement | null
      title: HTMLElement | null
    }

    get data(): AttachesToolData
    set data(value: AttachesToolData)

    render(): HTMLElement
    save(blockContent: HTMLElement): AttachesToolData
    onUpload(response: { success?: number; file?: AttachesFileData }): void
    uploadingFailed(message: string): void

    static get toolbox(): { title: string; icon: string }
    static get isReadOnlySupported(): boolean
  }
}
