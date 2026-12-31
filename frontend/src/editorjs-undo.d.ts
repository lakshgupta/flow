/**
 * editorjs-undo ships no type declarations (dist/bundle.js only). The plugin
 * surface we use is the single constructor — it self-registers shortcuts and
 * toolbar tunes through the editor instance.
 */
declare module 'editorjs-undo' {
  export default class Undo {
    constructor(options: {
      editor: unknown
      maxLength?: number
      debounceTimer?: number
      shortcuts?: { undo?: string | string[]; redo?: string | string[] }
    })
    undo(): Promise<void>
    redo(): Promise<void>
    clear(): void
    initialize(data: unknown): void
    registerChange(): void
  }
}
