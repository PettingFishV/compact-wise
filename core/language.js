import { strings } from './strings.js'

/** @typedef {import('./types.d.ts').Lang} Lang */
/** @typedef {import('./types.d.ts').LanguageRules} LanguageRules */

/** Enough to tell a language; keeps the patterns below cheap on a huge paste. */
const TEXT_CAP = 20_000

const FENCED = /(```|~~~)[\s\S]*?(?:\1|$)/g
/** Pasted blocks and system text arrive in tags. */
const TAGGED = /<([a-z][\w-]*)(?:\s[^<>]*)?>[\s\S]*?<\/\1>/gi

/** Whole lines nobody typed as prose: quotes, tags, indented code, shell prompts, slash commands, JSON, logs, stack traces. */
const QUOTED_LINE = new RegExp([
  /^\s*[<>[{}\]]/, /^(?: {4}|\t)/, /^\s*(?:[$!]\s|PS [^>]*>)/, /^\s*\/[a-z](?!.*[\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}])/u,
  /^\s*\d{4}-\d\d-\d\d/, /^\s*\d\d:\d\d:\d\d/,
  /^\s*(?:ERROR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL)\b/, /^\s*npm (?:ERR|error|warn)/,
  /^\s*(?:[\w.]*(?:Error|Exception|Warning)|error|warning|fatal)(?:\[\w+\])?:/,
  /^\s*at \S+.*[:(]/, /^\s*File "/, /^\s*Traceback /,
].map((r) => r.source).join('|'), 'u')

/** Stands in the prompt before what was typed. */
const PLACEHOLDER = /\[(?:Image|Pasted text) #\d+[^\]]*\]/g

/** Inline code, URLs, paths, flags. They end at CJK punctuation, and a URL at any CJK: Chinese puts no space there. */
const QUOTED_INLINE = new RegExp([
  /`[^`\n]*`/, /\b[a-z][\w+.-]*:\/\/[!-~]+/, /\b[a-z]:[\\/][^\s"'<>|\u{3000}-\u{303f}\u{ff00}-\u{ffef}]*/u,
  /(?<![\w.~@-])[\w.~@-]*[\\/][\w.~@\\/-]+/, /(?<!\S)--?[a-z][\w-]*/,
].map((r) => r.source).join('|'), 'giu')

/** snake_case, camelCase, CONSTANTS, file.ext, v2: names, whatever language surrounds them. */
const IDENTIFIER = /\b[A-Za-z0-9]*(?:[_\d.][A-Za-z0-9]|[a-z][A-Z]|[A-Z]{2})[\w.]*/g

const HAN = /[\u{3400}-\u{4dbf}\u{4e00}-\u{9fff}]/gu
/** Languages this module does not name. Kana and Hangul decide also beside Han. */
const KANA_HANGUL = /[\u{3040}-\u{30ff}\u{ac00}-\u{d7af}]/u
/** Cyrillic, accented Latin and others; not the multiplication sign or Greek units. A name in a Chinese line may have them. */
const OTHER = /[\u{c0}-\u{d6}\u{d8}-\u{f6}\u{f8}-\u{24f}\u{400}-\u{1fff}]/u
/** An English sentence has some of these; a run of names and commands has none. */
const ENGLISH = /\b(?:the|is|are|to|of|and|or|it|this|that|with|you|your|i|we|my|for|from|not|what|how|why|when|please|can|should|if|do|does|into)\b/i

/** @param {string} line @returns {Lang | 'other' | undefined} */
function lineLanguage(line) {
  const prose = line.replace(QUOTED_INLINE, ' ').replace(IDENTIFIER, ' ')
  if (KANA_HANGUL.test(prose)) return 'other'
  const han = prose.match(HAN)?.length ?? 0
  const words = prose.match(/[A-Za-z]+/g)?.length ?? 0
  const english = ENGLISH.test(prose)
  if (han > 0 && (han >= words || !english)) return 'zh'
  if (OTHER.test(prose)) return 'other'
  return english && words >= 3 && words >= 3 * han ? 'en' : undefined
}

/**
 * Language of the prose in one message; undefined when there is none or its lines disagree.
 * @param {string} text
 * @returns {Lang | undefined}
 */
export function textLanguage(text) {
  const typed = text.slice(0, TEXT_CAP).replace(FENCED, '\n').replace(TAGGED, '\n').replace(PLACEHOLDER, '')
  const found = new Set(typed.split(/\r?\n/).filter((line) => !QUOTED_LINE.test(line)).map(lineLanguage))
  found.delete(undefined)
  const [only] = found
  return found.size === 1 && only !== 'other' ? only : undefined
}

/** Reaches past a run of agent mail that a host could not tell from typing. */
const VOTERS = 20

/**
 * Chat language from what people typed. English also arrives in mail, logs and reminders, so any Chinese
 * character is enough to doubt it; Chinese needs only as many votes. Undefined means: say nothing.
 * @param {{ first?: string, recent: string[] }} texts
 * @param {Lang} [before] an earlier result; the host may have lost the messages it came from
 * @returns {Lang | undefined}
 */
export function chatLanguage({ first, recent }, before) {
  const texts = [first ?? '', ...recent.slice(-VOTERS)]
  const votes = [before, ...texts.map(textLanguage)]
  const zh = votes.filter((v) => v === 'zh').length
  const en = votes.filter((v) => v === 'en').length
  if (zh > 0) return zh >= en ? 'zh' : undefined
  return en > 0 && !texts.some((text) => text.search(HAN) >= 0) ? 'en' : undefined
}

/**
 * Per part, this call's rule wins over an earlier call's.
 * @param {LanguageRules} before
 * @param {LanguageRules} given
 * @returns {LanguageRules}
 */
export const mergeRules = (before, given) => ({
  chat: given.chat || before.chat,
  outputs: given.outputs.length > 0 ? given.outputs : before.outputs,
})

/**
 * Adds the chat language when compact_now named none: the configured one, else the detected one.
 * @param {LanguageRules} given
 * @param {Lang | undefined} configured also the language of the name
 * @param {Lang | undefined} detected
 * @returns {{ rules: LanguageRules, source: 'tool' | 'config' | 'detected' | 'none' }}
 */
export function resolveRules(given, configured, detected) {
  if (given.chat !== '') return { rules: given, source: 'tool' }
  const chat = configured ?? detected
  if (chat === undefined) return { rules: given, source: 'none' }
  return { rules: { ...given, chat: strings(configured).languageName[chat] }, source: configured ? 'config' : 'detected' }
}

/**
 * The chat language, then each output rule.
 * @param {LanguageRules} rules
 * @param {Lang | undefined} lang
 */
export const ruleItems = (rules, lang) =>
  [...(rules.chat ? [`${strings(lang).chat}${rules.chat}`] : []), ...rules.outputs].map((s) => s.replace(/\s+/g, ' '))

/**
 * @param {LanguageRules} rules
 * @param {Lang | undefined} lang
 * @returns {string | undefined} one line, undefined without rules
 */
export function rulesLine(rules, lang) {
  const items = ruleItems(rules, lang)
  return items.length === 0 ? undefined : strings(lang).rulesApply(items.join(strings(lang).separator))
}
