/**
 * Command block tool: embeds a command node reference in a note/task/home
 * document, lists that node's Taskfile tasks, runs one, and streams the output
 * inline.
 *
 * Stores `{ documentId, task? }` — the markdown codec maps a fenced
 * `flow-command` code block to this shape — so the reference round-trips to
 * markdown. `task` is the last task the reader chose; it pre-selects the row but
 * never triggers a run on its own.
 *
 * The block executes through the same endpoints as the command node's own
 * tasks panel (`loadCommandTasks` / `startCommandRun` / `streamCommandRunStatus`
 * / `cancelCommandRun`). It deliberately persists nothing into the enclosing
 * document: a command node records its own output under the reserved `## Output`
 * heading, and duplicating it here would make every run an edit of the note.
 */

import type { API, BlockTool, BlockToolData } from '@editorjs/editorjs'

import {
  cancelCommandRun,
  loadCommandRunStatus,
  loadCommandTasks,
  loadReferenceTargets,
  startCommandRun,
  streamCommandRunStatus,
  type CommandRunStatus,
  type CommandTaskInfo,
} from '../../../lib/api'

export interface FlowCommandData extends BlockToolData {
  documentId: string
  task?: string
}

export interface FlowCommandCandidate {
  id: string
  title: string
  graph: string
}

export interface FlowCommandConfig {
  /** Command nodes offered immediately, without a search round-trip. */
  commands?: FlowCommandCandidate[]
  /** Searches the workspace for command nodes. Defaults to the
   *  reference-targets endpoint filtered to `type === 'command'`, which is the
   *  same index the `[[` reference picker uses. */
  searchCommands?: (query: string) => Promise<FlowCommandCandidate[]>
  /** Graph to rank search results in (the enclosing document's graph). */
  graph?: string
}

/**
 * Default command search: reuse the reference-targets lookup and keep the
 * command nodes. One endpoint for both pickers means a document that is
 * referenceable is also runnable, with no second index to keep in sync.
 */
export async function searchCommandCandidates(query: string, graph?: string): Promise<FlowCommandCandidate[]> {
  const targets = await loadReferenceTargets(query, graph, 20)
  return targets
    .filter((target) => target.type === 'command')
    .map((target) => ({ id: target.id, title: target.title, graph: target.graph }))
}

/** One-line summary of a run's terminal state, for the block's status row. */
export function commandRunSummary(status: CommandRunStatus): string {
  if (status.status === 'running') return 'Running…'
  if (status.status === 'success') return `Finished (exit ${status.exitCode})`
  if (status.status === 'cancelled') return 'Cancelled'
  if (status.status === 'timeout') return 'Timed out'
  return status.error !== '' ? `Failed: ${status.error}` : `Failed (exit ${status.exitCode})`
}

export class FlowCommand implements BlockTool {
  private api: API
  private data: FlowCommandData
  private readOnly: boolean
  private config: FlowCommandConfig

  private tasks: CommandTaskInfo[] = []
  private runStatus: CommandRunStatus | null = null
  private disposeStream: (() => void) | null = null
  /** Rendered status/output row, kept so a run can repaint without a rebuild. */
  private statusRow: HTMLElement | null = null
  private output: HTMLElement | null = null
  private runButtons: HTMLButtonElement[] = []
  private cancelButton: HTMLButtonElement | null = null
  private notFound = false

  static get toolbox() {
    return {
      title: 'Command',
      icon: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
    }
  }

  static get isReadOnlySupported() {
    return true
  }

  constructor({
    data,
    api,
    readOnly,
    config,
  }: {
    data?: Partial<FlowCommandData>
    api: API
    readOnly?: boolean
    config?: FlowCommandConfig
  }) {
    this.api = api
    this.readOnly = readOnly === true
    this.config = config ?? {}
    this.data = { documentId: data?.documentId ?? '', ...(data?.task !== undefined ? { task: data.task } : {}) }
  }

  render(): HTMLElement {
    const holder = document.createElement('div')
    holder.classList.add('flow-command-block')

    if (this.data.documentId === '') {
      holder.appendChild(this.buildTargetPicker())
      return holder
    }

    const candidate = (this.config.commands ?? []).find((item) => item.id === this.data.documentId)

    const header = document.createElement('div')
    header.classList.add('flow-command-block-header')
    const title = document.createElement('span')
    title.classList.add('flow-command-block-title')
    title.textContent = candidate?.title ?? this.data.documentId
    header.appendChild(title)
    const target = document.createElement('code')
    target.classList.add('flow-command-block-target')
    target.textContent = this.data.documentId
    header.appendChild(target)
    holder.appendChild(header)

    const taskList = document.createElement('div')
    taskList.classList.add('flow-command-block-tasks')
    holder.appendChild(taskList)

    this.statusRow = document.createElement('div')
    this.statusRow.classList.add('flow-command-block-status')
    holder.appendChild(this.statusRow)

    this.output = document.createElement('pre')
    this.output.classList.add('flow-command-block-output')
    this.output.hidden = true
    holder.appendChild(this.output)

    // A target that is missing from the configured candidates may still exist
    // in the workspace, so the API is the only authority on "gone": load the
    // tasks and let a failure render the not-found state.
    void this.loadTasks(taskList)
    return holder
  }

  /** Fetch the command node's tasks; a 404 is a genuine not-found state. */
  private async loadTasks(taskList: HTMLElement): Promise<void> {
    try {
      this.tasks = await loadCommandTasks(this.data.documentId)
      this.notFound = false
      this.renderTasks(taskList)
    } catch {
      this.notFound = true
      this.renderNotFound(taskList)
    }
  }

  private renderNotFound(taskList: HTMLElement): void {
    taskList.innerHTML = ''
    const message = document.createElement('p')
    message.classList.add('flow-command-block-missing')
    message.textContent = 'This command node no longer exists.'
    taskList.appendChild(message)
    if (!this.readOnly) {
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.classList.add('flow-command-block-remove')
      remove.textContent = 'Remove reference'
      remove.addEventListener('click', () => {
        this.data.documentId = ''
        const holder = taskList.closest('.flow-command-block')
        if (holder instanceof HTMLElement) {
          holder.innerHTML = ''
          holder.appendChild(this.buildTargetPicker())
        }
      })
      taskList.appendChild(remove)
    }
  }

  private renderTasks(taskList: HTMLElement): void {
    taskList.innerHTML = ''
    this.runButtons = []
    if (this.tasks.length === 0) {
      const empty = document.createElement('p')
      empty.classList.add('flow-command-block-empty')
      empty.textContent = 'This command node defines no tasks.'
      taskList.appendChild(empty)
      return
    }

    for (const task of this.tasks) {
      const row = document.createElement('div')
      row.classList.add('flow-command-block-task')

      const label = document.createElement('span')
      label.classList.add('flow-command-block-task-name')
      label.textContent = task.name
      row.appendChild(label)

      if (task.desc !== '') {
        const desc = document.createElement('span')
        desc.classList.add('flow-command-block-task-desc')
        desc.textContent = task.desc
        row.appendChild(desc)
      }

      const run = document.createElement('button')
      run.type = 'button'
      run.classList.add('flow-command-block-run')
      run.textContent = 'Run'
      run.disabled = this.readOnly
      run.addEventListener('click', () => void this.runTask(task.name))
      row.appendChild(run)
      this.runButtons.push(run)

      taskList.appendChild(row)
    }

    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.classList.add('flow-command-block-cancel')
    cancel.textContent = 'Cancel'
    cancel.hidden = true
    cancel.addEventListener('click', () => {
      const runId = this.runStatus?.runId
      if (runId === undefined || runId === '') return
      void cancelCommandRun(runId).then((status) => this.applyStatus(status)).catch(() => {})
    })
    this.cancelButton = cancel
    taskList.appendChild(cancel)

    this.applyTaskSelection()
  }

  /** Pre-select the remembered task, if it still exists. */
  private applyTaskSelection(): void {
    if (this.data.task === undefined) return
    const index = this.tasks.findIndex((task) => task.name === this.data.task)
    if (index < 0) return
    this.runButtons[index]?.classList.add('flow-command-block-run--selected')
  }

  private async runTask(taskName: string): Promise<void> {
    this.data.task = taskName
    try {
      const start = await startCommandRun(this.data.documentId, taskName)
      this.syncRunListeners()
      const initial = await loadCommandRunStatus(start.runId)
      this.applyStatus(initial)
      this.disposeStream = streamCommandRunStatus(
        start.runId,
        (status) => this.applyStatus(status),
        () => {
          // Transport loss: fall back to a one-shot status read.
          void loadCommandRunStatus(start.runId).then((status) => this.applyStatus(status)).catch(() => {})
        },
      )
    } catch (error) {
      this.renderRunError(this.runErrorMessage(error))
    }
  }

  /** A 409 means the node already has a run in flight. */
  private runErrorMessage(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('409') || /already running/i.test(message)) {
      return 'This command node is already running a task.'
    }
    return `Could not start the task: ${message}`
  }

  private renderRunError(message: string): void {
    if (this.statusRow === null) return
    this.statusRow.textContent = message
  }

  private applyStatus(status: CommandRunStatus): void {
    this.runStatus = status
    const running = status.status === 'running'

    if (this.statusRow !== null) {
      this.statusRow.textContent = commandRunSummary(status)
    }
    if (this.output !== null) {
      this.output.textContent = status.output
      this.output.hidden = status.output === ''
    }
    for (const button of this.runButtons) {
      button.disabled = running || this.readOnly
    }
    if (this.cancelButton !== null) {
      this.cancelButton.hidden = !running
    }
    if (!running) {
      this.syncRunListeners()
    }
  }

  /** Drop the SSE subscription once a run reaches a terminal state. */
  private syncRunListeners(): void {
    if (this.runStatus !== null && this.runStatus.status === 'running') return
    this.disposeStream?.()
    this.disposeStream = null
  }

  /**
   * A picker of the command nodes this workspace knows about: the supplied
   * candidates when the host provides them, otherwise a search over the
   * reference index so an empty block is still usable on its own.
   */
  private buildTargetPicker(): HTMLElement {
    const picker = document.createElement('div')
    picker.classList.add('flow-command-block-picker')

    const supplied = this.config.commands ?? []
    if (supplied.length > 0) {
      picker.appendChild(this.buildTargetSelect(supplied))
      return picker
    }

    const search = document.createElement('input')
    search.type = 'search'
    search.classList.add('flow-command-block-search')
    search.placeholder = 'Search command nodes…'
    search.setAttribute('aria-label', 'Search command nodes')
    picker.appendChild(search)

    const results = document.createElement('div')
    results.classList.add('flow-command-block-results')
    picker.appendChild(results)

    const runSearch = this.config.searchCommands ?? ((query: string) => searchCommandCandidates(query, this.config.graph))
    let pending = 0
    const searchNow = (query: string): void => {
      const trimmed = query.trim()
      if (trimmed === '') {
        results.innerHTML = ''
        return
      }
      const ticket = ++pending
      void runSearch(trimmed)
        .then((candidates) => {
          // Ignore a slow response that a newer keystroke has superseded.
          if (ticket !== pending) return
          this.renderTargetResults(results, candidates)
        })
        .catch(() => {
          if (ticket !== pending) return
          this.renderTargetResults(results, [])
        })
    }

    search.addEventListener('input', () => searchNow(search.value))
    return picker
  }

  private renderTargetResults(container: HTMLElement, candidates: FlowCommandCandidate[]): void {
    container.innerHTML = ''
    if (candidates.length === 0) {
      const empty = document.createElement('p')
      empty.classList.add('flow-command-block-no-results')
      empty.textContent = 'No matching command nodes.'
      container.appendChild(empty)
      return
    }
    container.appendChild(this.buildTargetSelect(candidates))
  }

  /** Choosing a target rebinds the block and rebuilds it around that node. */
  private buildTargetSelect(candidates: FlowCommandCandidate[]): HTMLElement {
    const select = document.createElement('select')
    select.classList.add('flow-command-block-target-picker')

    const placeholder = document.createElement('option')
    placeholder.value = ''
    placeholder.textContent = 'Choose a command node…'
    select.appendChild(placeholder)

    for (const command of candidates) {
      const option = document.createElement('option')
      option.value = command.id
      option.textContent = command.title
      select.appendChild(option)
    }

    select.addEventListener('change', () => {
      const chosen = select.value
      if (chosen === '') return
      this.data.documentId = chosen
      const holder = select.closest('.flow-command-block')
      if (holder instanceof HTMLElement) {
        holder.innerHTML = ''
        holder.appendChild(this.render())
      }
    })
    return select
  }

  save(): FlowCommandData {
    return {
      documentId: this.data.documentId,
      ...(this.data.task !== undefined && this.data.task !== '' ? { task: this.data.task } : {}),
    }
  }

  /** Editor.js calls `removed()` when the block leaves the document and
   *  `destroy()` when the editor is destroyed; both close the SSE stream. */
  removed(): void {
    this.destroy()
  }

  destroy(): void {
    this.disposeStream?.()
    this.disposeStream = null
  }
}
