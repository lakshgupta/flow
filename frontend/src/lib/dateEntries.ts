export type DateEntry = {
  date: string; // YYYY-MM-DD
  content: string;
};

const DATE_HEADING_LINE_RE = /^## (\d{4}-\d{2}-\d{2})(\s|$)/;

function splitLines(body: string): string[] {
  return body.split("\n")
}

function collectNonEmptyBlocks(body: string): string[] {
  const blocks: string[] = []
  let currentLines: string[] = []

  function flushBlock() {
    const block = currentLines.join("\n").trim()
    if (block.length > 0) {
      blocks.push(block)
    }
    currentLines = []
  }

  for (const line of splitLines(body)) {
    if (line.trim() === "") {
      flushBlock()
      continue
    }

    currentLines.push(line)
  }

  flushBlock()
  return blocks
}

/**
 * Parse markdown body into date-keyed sections.
 * Sections start at a `## YYYY-MM-DD` heading and run until the next such heading
 * or end of string. Content is the text *after* the heading line, trimmed.
 */
export function parseDateEntries(body: string): DateEntry[] {
  const entries: DateEntry[] = []
  let currentDate: string | null = null
  let currentLines: string[] = []

  for (const line of splitLines(body)) {
    const match = DATE_HEADING_LINE_RE.exec(line)
    if (match) {
      if (currentDate !== null) {
        entries.push({ date: currentDate, content: currentLines.join('\n').trim() })
      }
      currentDate = match[1]
      currentLines = []
    } else if (currentDate !== null) {
      currentLines.push(line)
    }
  }

  if (currentDate !== null) {
    entries.push({ date: currentDate, content: currentLines.join('\n').trim() })
  }

  return entries
}

/**
 * Calendar entries are explicit: only the links the editor writes for the
 * slash commands (`[2026-12-05 18:30](#flow-date?date=2026-12-05&time=18%3A30)`)
 * count. A date that merely appears in prose — `meeting on 2026-12-05`, or a
 * `## 2026-12-05` heading — is content, not a calendar entry, and is ignored.
 */
export const FLOW_DATE_MARKER = '#flow-date?'

const FLOW_DATE_MARKER_PATTERN = /#flow-date\?([^)\s"'>]*)/g
const ISO_DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/
const CLOCK_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/

export type DateEntryRef = {
  date: string // YYYY-MM-DD
  /** Local wall-clock time (HH:mm), or null for a date-only entry. */
  time: string | null
}

/**
 * `#flow-date?date=…&time=…&entry=1` href for an explicit calendar entry.
 *
 * `entry=1` is what separates a stored entry from a bare date the renderer
 * linkifies on the fly: the stylesheet keys the chip treatment on it and the
 * calendar parser requires the whole link, so prose dates never become entries.
 */
export function buildDateEntryHref(date: string, time: string | null = null): string {
  const params = new URLSearchParams({ date })
  if (time !== null && time !== '') params.set('time', time)
  params.set('entry', '1')
  return `${FLOW_DATE_MARKER}${params.toString()}`
}

/** The visible text of an entry: the date, plus the time when it has one. */
export function dateEntryLabel(date: string, time: string | null = null): string {
  return time === null || time === '' ? date : `${date} ${time}`
}

/** Markdown link for an explicit calendar entry. */
export function buildDateEntryMarkdown(date: string, time: string | null = null): string {
  return `[${dateEntryLabel(date, time)}](${buildDateEntryHref(date, time)})`
}

/** Every explicit calendar entry in a body, in document order. */
export function dateEntriesIn(body: string): DateEntryRef[] {
  const entries: DateEntryRef[] = []
  for (const match of body.matchAll(FLOW_DATE_MARKER_PATTERN)) {
    // A stored raw-HTML anchor keeps `&` escaped; the query parser wants both.
    const params = new URLSearchParams(match[1].replace(/&amp;/g, '&'))
    const date = (params.get('date') ?? '').trim()
    if (!ISO_DATE_RE.test(date)) continue
    const rawTime = (params.get('time') ?? '').trim()
    entries.push({ date, time: CLOCK_RE.test(rawTime) ? rawTime : null })
  }
  return entries
}

/** The set of dates that carry at least one explicit entry. */
export function datesWithEntries(body: string): Set<string> {
  return new Set(dateEntriesIn(body).map((entry) => entry.date))
}

export function todayString(): string {
  return toISODateString(new Date())
}

export function toISODateString(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Return every distinct paragraph/block in `body` that carries an explicit
 * entry for `date` (a `#flow-date` link), in document order. Prose that merely
 * mentions the date is not an entry.
 */
export function findAllDateMentions(body: string, date: string): string[] {
  return collectNonEmptyBlocks(body).filter((block) =>
    dateEntriesIn(block).some((entry) => entry.date === date),
  )
}
