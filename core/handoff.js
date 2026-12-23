import { ruleItems, rulesLine } from './language.js'
import { strings } from './strings.js'

/** @typedef {import('./types.d.ts').Handoff} Handoff */
/** @typedef {import('./types.d.ts').Lang} Lang */
/** @typedef {import('./types.d.ts').LanguageRules} LanguageRules */

/** Items of context repeated in a continuation; the file has the rest. Pending items are not capped. */
const DECISIONS_CAP = 12
const ARTIFACTS_CAP = 16

/** @param {unknown} v */
const text = (v) => (typeof v === 'string' ? v.trim() : '')

/** Objects and arrays may arrive as JSON in a string. @param {unknown} v @returns {unknown} */
function unwrap(v) {
  if (typeof v !== 'string') return v
  try {
    const parsed = JSON.parse(v)
    return typeof parsed === 'object' ? parsed : v
  } catch {
    return v
  }
}

/** An array, one item per line, or a single item. An item of another type is kept as JSON. @param {unknown} value */
function list(value) {
  const v = unwrap(value)
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split('\n') : typeof v === 'object' && v !== null ? [v] : []
  return items.map((item) => (typeof item === 'string' || item === null ? text(item) : JSON.stringify(item))).filter(Boolean)
}

/** A malformed value counts as absent; it never blocks a compaction. @param {unknown} value @returns {LanguageRules} */
function languageRules(value) {
  const v = /** @type {Record<string, unknown> | null | undefined} */ (unwrap(value))
  return { chat: text(v?.chat), outputs: list(v?.outputs) }
}

/**
 * @param {unknown} args arguments of compact_now
 * @returns {{ handoff: Handoff, missing: string[] }} `missing`: required fields without a value
 */
export function normalizeHandoff(args) {
  const a = /** @type {Record<string, unknown>} */ (typeof args === 'object' && args !== null ? args : {})
  /** @type {Handoff} */
  const handoff = {
    node: text(a.node),
    objective: text(a.objective),
    next_step: text(a.next_step),
    standing_orders: list(a.standing_orders),
    decisions: list(a.decisions),
    artifacts: list(a.artifacts),
    pending: list(a.pending),
    done: list(a.done),
    drop: list(a.drop),
    lessons: list(a.lessons),
    language: languageRules(a.language),
  }
  return { handoff, missing: /** @type {const} */ (['node', 'next_step']).filter((f) => handoff[f] === '') }
}

/** @param {readonly string[]} items */
export const bullets = (items) => items.map((s) => `- ${s}`).join('\n')

/** The fence is longer than any backtick run inside, so the text stays verbatim. @param {string} s */
export function fenced(s) {
  const longest = Math.max(2, ...(s.match(/`+/g) ?? []).map((m) => m.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}\n${s}\n${fence}`
}

/**
 * @param {Handoff} h
 * @param {{ lang: Lang | undefined, intent?: string, recent: readonly string[] }} o intent: the person's first message
 */
export function renderHandoff(h, { lang, intent, recent }) {
  const t = strings(lang)
  const out = [t.handoffTitle(h.node)]
  /** @param {string} title @param {string} body */
  const section = (title, body) => body !== '' && out.push(`## ${title}`, body)
  section(t.language, bullets(ruleItems(h.language, lang)))
  section(t.objective, h.objective)
  if (intent && !recent.includes(intent)) section(t.intent, fenced(intent))
  section(t.standing, bullets(h.standing_orders))
  section(t.decisions, bullets(h.decisions))
  section(t.artifacts, bullets(h.artifacts))
  section(t.pending, bullets(h.pending))
  section(t.done, bullets(h.done))
  section(t.next, h.next_step)
  section(t.lessons, bullets(h.lessons))
  section(t.dropped, bullets(h.drop))
  section(t.recent, recent.map(fenced).join('\n\n'))
  return `${out.join('\n\n')}\n`
}

/**
 * @param {string} dataDir
 * @param {number} now
 * @param {string} node
 */
export function handoffPath(dataDir, now, node) {
  const slug = node.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') || 'handoff'
  return `${dataDir}/handoff/${new Date(now).toISOString().replace(/[:.]/g, '-')}-${slug}.md`
}

/**
 * The prompt that resumes the work after a compaction. It starts with our marker, so an adapter can
 * tell it from what a person typed.
 * @param {Handoff} h
 * @param {{ lang: Lang | undefined, before: number, after?: number, file: string, history?: string, full: boolean }} o
 *   before, after: percent; full: the summarizer saw no instructions, so repeat decisions and artifacts
 */
export function continuationText(h, { lang, before, after, file, history, full }) {
  const t = strings(lang)
  /** @param {string} title @param {readonly string[]} items @param {number} [cap] */
  const part = (title, items, cap = Infinity) => {
    if (items.length === 0) return ''
    const more = items.length > cap ? `\n${t.more(items.length - cap)}` : ''
    return `${title}${t.colon}\n${bullets(items.slice(0, cap))}${more}`
  }
  return [
    t.compacted(before, after, file),
    rulesLine(h.language, lang),
    `${t.node}${t.colon}${h.node}`,
    h.objective && `${t.objective}${t.colon}${h.objective}`,
    `${t.next}${t.colon}${h.next_step}`,
    part(t.standing, h.standing_orders),
    part(t.pending, h.pending),
    full && part(t.decisions, h.decisions, DECISIONS_CAP),
    full && part(t.artifacts, h.artifacts, ARTIFACTS_CAP),
    [t.resume, history].filter(Boolean).join(' '),
  ].filter(Boolean).join('\n\n')
}
