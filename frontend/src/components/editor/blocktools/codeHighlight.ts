/**
 * Syntax highlighting for the code block.
 *
 * Prism is used programmatically (never as an auto-scanning script): the code
 * tool renders the highlighted HTML into a layer behind its transparent
 * textarea, so highlighting follows typing without touching the stored value.
 * Only a curated set of grammars is imported; the block's fence language is
 * preserved verbatim either way, and an unknown language simply renders as
 * plain text.
 */

import * as Prism from 'prismjs'
// Core ships markup, css, clike and javascript; these pull in the grammars the
// toolbar offers. Keep the list small: every import is bundle weight.
import 'prismjs/components/prism-bash'
import 'prismjs/components/prism-c'
import 'prismjs/components/prism-cpp'
import 'prismjs/components/prism-diff'
import 'prismjs/components/prism-go'
import 'prismjs/components/prism-java'
import 'prismjs/components/prism-json'
import 'prismjs/components/prism-markdown'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-rust'
import 'prismjs/components/prism-sql'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-yaml'

// The tool highlights explicitly; Prism must not scan the document on load.
// Core assigns itself to `globalThis.Prism`, and that live object is where the
// `manual` flag has to be set (the ES module namespace is read-only).
const prismGlobal = (globalThis as unknown as { Prism?: { manual?: boolean } }).Prism
if (prismGlobal !== undefined) prismGlobal.manual = true

/** Languages offered by the code block's picker. */
export const CODE_LANGUAGES = [
  { id: 'text', label: 'Plain text' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'json', label: 'JSON' },
  { id: 'bash', label: 'Shell' },
  { id: 'go', label: 'Go' },
  { id: 'python', label: 'Python' },
  { id: 'rust', label: 'Rust' },
  { id: 'java', label: 'Java' },
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
  { id: 'sql', label: 'SQL' },
  { id: 'markup', label: 'HTML / XML' },
  { id: 'css', label: 'CSS' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'yaml', label: 'YAML' },
  { id: 'diff', label: 'Diff' },
] as const

/** Fence aliases people write by hand, mapped to Prism grammar ids. */
const LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  py: 'python',
  rb: 'python',
  rs: 'rust',
  'c++': 'cpp',
  html: 'markup',
  xml: 'markup',
  svg: 'markup',
  md: 'markdown',
  htm: 'markup',
}

/** The Prism grammar id for a stored fence language (`text` when unknown). */
export function normalizeCodeLanguage(lang: string | null | undefined): string {
  const raw = (lang ?? '').trim().toLowerCase()
  if (raw === '') return 'text'
  const aliased = LANGUAGE_ALIASES[raw] ?? raw
  return Prism.languages[aliased] === undefined ? 'text' : aliased
}

/** True when the picker can represent the stored language (aliases included). */
export function isKnownCodeLanguage(lang: string | null | undefined): boolean {
  const raw = (lang ?? '').trim().toLowerCase()
  if (raw === '') return true
  if (['text', 'txt', 'plaintext', 'none'].includes(raw)) return true
  return normalizeCodeLanguage(raw) !== 'text'
}

/** Human label for a stored fence language. */
export function codeLanguageLabel(lang: string | null | undefined): string {
  const raw = (lang ?? '').trim()
  if (raw === '') return 'Plain text'
  if (!isKnownCodeLanguage(raw)) return raw
  const normalized = normalizeCodeLanguage(raw)
  return CODE_LANGUAGES.find((language) => language.id === normalized)?.label ?? 'Plain text'
}

function escapeHTML(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Highlighted HTML for `code`; escaped text when the language is unknown. */
export function highlightCode(code: string, lang: string | null | undefined): string {
  const language = normalizeCodeLanguage(lang)
  const grammar = Prism.languages[language]
  if (language === 'text' || grammar === undefined) return escapeHTML(code)
  try {
    return Prism.highlight(code, grammar, language)
  } catch {
    // A malformed grammar or token stream must never break the editor.
    return escapeHTML(code)
  }
}
