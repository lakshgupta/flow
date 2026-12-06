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
  /** Told when a menu render mints this block's identity, so the editor can
   *  tag the block element without waiting for a content save. */
  metadataMinted?: (blockId: string, blockIndex: number) => void
}

export type BlockPinTuneConfig = {
  controller?: BlockPinController
}

const PIN_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`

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
  api?: { blocks?: { getCurrentBlockIndex?: () => number } }
  config?: BlockPinTuneConfig
  data?: unknown
}

export class BlockPinTune {
  static get isTune(): boolean {
    return true
  }

  private readonly initialMetadata: unknown
  private metadata: FlowBlockMetadata | null = null
  private readonly controller?: BlockPinController
  private readonly api?: TuneConstructorArgs['api']
  private item: HTMLDivElement | null = null
  private title: HTMLDivElement | null = null

  constructor({ api, config, data }: TuneConstructorArgs) {
    this.controller = config?.controller
    this.api = api
    this.initialMetadata = data
  }

  /** Identity is minted on the first save or menu render, never on mount. */
  private metadataForUse(): FlowBlockMetadata {
    if (this.metadata === null) {
      this.metadata = ensureBlockMetadata(this.initialMetadata)
    }
    return this.metadata
  }

  /** Persist identity and creation time with the block. */
  save(): FlowBlockMetadata {
    return { ...this.metadataForUse() }
  }

  /**
   * Render a native Editor.js popover row, so the entry inherits the same
   * type, spacing and hover treatment as the built-in settings items.
   */
  render(): HTMLElement {
    // Opening the block settings menu is the first moment this identity is
    // needed: mint it here instead of for every block during render.
    const metadata = this.metadataForUse()
    const blockIndex = this.api?.blocks?.getCurrentBlockIndex?.()
    if (blockIndex !== undefined && blockIndex >= 0) {
      this.controller?.metadataMinted?.(metadata.blockId, blockIndex)
    }
    const item = document.createElement('div')
    item.className = 'ce-popover-item flow-pin-tune'
    item.dataset.itemType = 'button'
    item.tabIndex = 0
    item.setAttribute('role', 'button')

    const icon = document.createElement('div')
    icon.className = 'ce-popover-item__icon ce-popover-item__icon--tool'
    icon.innerHTML = PIN_ICON

    const title = document.createElement('div')
    title.className = 'ce-popover-item__title'
    item.dataset.flowBlockId = metadata.blockId

    item.append(icon, title)
    this.item = item
    this.title = title
    this.renderLabel()

    item.addEventListener('click', () => {
      void this.toggle()
    })
    item.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      void this.toggle()
    })
    return item
  }

  private renderLabel(): void {
    if (this.item === null || this.title === null) return
    const metadata = this.metadataForUse()
    const pinned = this.controller?.isPinned(metadata.blockId) ?? false
    this.title.textContent = pinned ? 'Unpin' : 'Pin'
    this.item.setAttribute('aria-pressed', String(pinned))
    this.item.classList.toggle('ce-popover-item--active', pinned)
  }

  private async toggle(): Promise<void> {
    if (this.controller === undefined || this.item === null) return
    const metadata = this.metadataForUse()
    const nextPinned = !this.controller.isPinned(metadata.blockId)
    this.item.classList.add('ce-popover-item--disabled')
    try {
      const result = await this.controller.toggle(metadata.blockId, nextPinned)
      if (this.title !== null) this.title.textContent = result ? 'Unpin' : 'Pin'
      this.item.setAttribute('aria-pressed', String(result))
      this.item.classList.toggle('ce-popover-item--active', result)
    } finally {
      this.item.classList.remove('ce-popover-item--disabled')
    }
  }
}
