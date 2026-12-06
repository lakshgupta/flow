/**
 * Global Editor.js block tune for Flow's per-block identity and pin action.
 *
 * Every block carries `tunes.flowBlock = { blockId, createdAt }`. Editor.js
 * drops its own internal block id from saved output, but tune data round-trips
 * through render/save, so this is the durable identity pin records are keyed
 * on. The same tune renders the Pin/Unpin entry in the block settings menu.
 */

export type FlowBlockMetadata = {
  blockId: string
  createdAt: string
}

/** What the tune needs from its host: pin state and the ability to change it. */
export type BlockPinController = {
  isPinned: (blockId: string) => boolean
  /** Returns the resulting pinned state, so the menu label flips immediately. */
  toggle: (blockId: string, nextPinned: boolean) => Promise<boolean>
}

export type BlockPinTuneConfig = {
  controller?: BlockPinController
}

function newBlockId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  // Old browsers without randomUUID: enough entropy for a block key.
  return `block-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Keep an existing id/timestamp, mint whichever value is missing. Pure so the
 * metadata contract can be tested without Editor.js.
 */
export function ensureBlockMetadata(
  data: unknown,
  now: () => Date = () => new Date(),
): FlowBlockMetadata {
  const raw = (data ?? {}) as Partial<FlowBlockMetadata>
  const blockId =
    typeof raw.blockId === 'string' && raw.blockId.trim() !== '' ? raw.blockId : newBlockId()
  const createdAt =
    typeof raw.createdAt === 'string' && raw.createdAt.trim() !== ''
      ? raw.createdAt
      : now().toISOString()
  return { blockId, createdAt }
}

type TuneConstructorArgs = {
  api?: unknown
  config?: BlockPinTuneConfig
  data?: unknown
}

export class BlockPinTune {
  static get isTune(): boolean {
    return true
  }

  private readonly metadata: FlowBlockMetadata
  private readonly controller?: BlockPinController
  private button: HTMLButtonElement | null = null

  constructor({ config, data }: TuneConstructorArgs) {
    this.controller = config?.controller
    this.metadata = ensureBlockMetadata(data)
  }

  /** Persist identity and creation time with the block. */
  save(): FlowBlockMetadata {
    return { ...this.metadata }
  }

  render(): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.className = 'flow-pin-tune'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'flow-pin-tune-button'
    button.dataset.blockId = this.metadata.blockId
    wrapper.appendChild(button)
    this.button = button
    this.renderLabel()
    button.addEventListener('click', () => {
      void this.toggle()
    })
    return wrapper
  }

  private renderLabel(): void {
    if (this.button === null) return
    const pinned = this.controller?.isPinned(this.metadata.blockId) ?? false
    this.button.textContent = pinned ? 'Unpin block' : 'Pin block'
    this.button.setAttribute('aria-pressed', String(pinned))
    this.button.classList.toggle('flow-pin-tune-button-pinned', pinned)
  }

  private async toggle(): Promise<void> {
    if (this.controller === undefined || this.button === null) return
    const nextPinned = !this.controller.isPinned(this.metadata.blockId)
    this.button.disabled = true
    try {
      const result = await this.controller.toggle(this.metadata.blockId, nextPinned)
      this.button.textContent = result ? 'Unpin block' : 'Pin block'
      this.button.setAttribute('aria-pressed', String(result))
      this.button.classList.toggle('flow-pin-tune-button-pinned', result)
    } finally {
      this.button.disabled = false
    }
  }
}
