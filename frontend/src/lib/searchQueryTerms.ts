/**
 * Plain terms worth highlighting in workspace search results.
 *
 * The right-rail query box is Elasticsearch-flavoured (`title:parser -label:archive`,
 * `status:Done AND updated:[2026-09-01 TO *]`, quoted phrases, `wild*`). Results
 * are highlighted against the user's keywords, so this pulls out just the text
 * that can appear in a title, description, or snippet:
 *
 *   - field prefixes (`title:`) are dropped, retaining the value
 *   - boolean operators (`AND`/`OR`/`NOT`) and range clauses are ignored
 *   - unary `+`/`-`, grouping parentheses, and wildcard markers are stripped
 *   - quoted phrases stay together so they highlight as one run
 *
 * Terms are returned in query order, de-duplicated case-insensitively.
 */

/** Field names the search UI documents; only these are treated as prefixes. */
const QUERY_FIELDS = new Set([
  'title',
  'body',
  'label',
  'description',
  'type',
  'graph',
  'feature',
  'path',
  'id',
  'status',
  'name',
  'created',
  'updated',
])

const BOOLEAN_WORDS = new Set(['and', 'or', 'not', 'to'])

export function searchHighlightTerms(query: string): string[] {
  const terms: string[] = []
  const seen = new Set<string>()

  const addTerm = (candidate: string): void => {
    let value = candidate.trim()
    // Grouping parentheses can be glued to the term on either side.
    value = value.replace(/^\(+/, '').replace(/\)+$/, '')
    // Unary require / exclude markers.
    if (value.startsWith('+')) value = value.slice(1)
    if (value.startsWith('-')) value = value.slice(1)

    const field = /^([A-Za-z_]+):(.*)$/.exec(value)
    if (field !== null && QUERY_FIELDS.has(field[1].toLowerCase())) {
      value = field[2]
    }

    value = value.replace(/[*?]/g, '').trim()
    if (value === '') return

    const key = value.toLowerCase()
    if (BOOLEAN_WORDS.has(key) || seen.has(key)) return
    seen.add(key)
    terms.push(value)
  }

  // Range clauses carry dates and `TO`; they never appear verbatim in a result.
  const text = query.replace(/\[[^\]]*\]/g, ' ')

  // Scan character by character so a quoted phrase survives being split by
  // whitespace, even with a field prefix in front of it (`title:"retry budget"`).
  let token = ''
  let inQuotes = false
  for (const char of text) {
    if (char === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (!inQuotes && /\s/.test(char)) {
      addTerm(token)
      token = ''
      continue
    }
    token += char
  }
  addTerm(token)

  return terms
}
