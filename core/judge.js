import { strings } from './strings.js'

const NOTES_CAP = 2_500

/**
 * @param {import('./types.d.ts').Lang | undefined} lang
 * @param {import('./types.d.ts').Host['caps']} caps
 */
export function judgeQuestion(lang, caps) {
  const t = strings(lang).judge
  return [
    ...t.rules,
    caps.instructions ? t.notesForSummarizer : t.notesForSelf,
    ...(caps.toolResultChars === undefined ? [] : [t.truncated(caps.toolResultChars)]),
  ].join('\n')
}

/**
 * @param {string} text the model's answer
 * @returns {{ compact: boolean, reason: string, notes: string } | undefined} undefined when the first line names no verdict
 */
export function parseVerdict(text) {
  const [first, ...rest] = text.trim().split(/\r?\n/)
  const m = /^[\s*`#]*(COMPACT|WAIT)\b[\s*`]*[:\u{ff1a}]?[\s*`]*(.*)$/u.exec(first)
  if (!m) return undefined
  return { compact: m[1] === 'COMPACT', reason: m[2].trim(), notes: rest.join('\n').trim().slice(0, NOTES_CAP) }
}
