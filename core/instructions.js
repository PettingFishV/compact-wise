import { bullets, fenced, renderHandoff } from './handoff.js'
import { ruleItems } from './language.js'
import { strings } from './strings.js'

/** @typedef {import('./types.d.ts').Handoff} Handoff */
/** @typedef {import('./types.d.ts').Lang} Lang */
/** @typedef {import('./types.d.ts').LanguageRules} LanguageRules */

/** Standing orders, pending items, the next step and the language rules are never cut, so they alone may exceed it. */
const INSTRUCTIONS_CAP = 8_000
/** One pasted document must not crowd out the rest. */
const MESSAGE_CAP = 1_500
/** The tail stays: questions and drafts sit there. The summarizer also reads the answer in the conversation. */
const ANSWER_CAP = 3_000

/** @param {string} s */
const over = (s) => s.length > INSTRUCTIONS_CAP
/** @param {string} s */
const capMessage = (s) => (s.length > MESSAGE_CAP ? `${s.slice(0, MESSAGE_CAP)}\n[...]` : s)
/** @param {LanguageRules} rules @param {Lang | undefined} lang */
const languageOrder = (rules, lang) => (ruleItems(rules, lang).length === 0 ? [] : [strings(lang).writeIn(rules.chat)])

/**
 * For a compaction that compact_now asked for. Over the cap, cut in this order: done, the oldest user
 * messages, dropped threads, lessons, the original request, decisions, artifacts.
 * @param {Handoff} handoff
 * @param {{ lang: Lang | undefined, intent?: string, recent: readonly string[], file: string }} o
 */
export function handoffInstructions(handoff, { lang, intent, recent, file }) {
  const t = strings(lang)
  let h = handoff
  let request = intent && capMessage(intent)
  let messages = recent.map(capMessage)
  const build = () => [
    t.handoffPreamble,
    ...languageOrder(h.language, lang),
    renderHandoff(h, { lang, intent: request, recent: messages }),
    t.handoffFile(file),
  ].join('\n\n')
  if (over(build())) h = { ...h, done: [] }
  while (over(build()) && messages.length > 0) messages = messages.slice(1)
  if (over(build())) h = { ...h, drop: [] }
  if (over(build())) h = { ...h, lessons: [] }
  if (over(build())) request = undefined
  while (over(build()) && h.decisions.length > 0) h = { ...h, decisions: h.decisions.slice(0, -1) }
  while (over(build()) && h.artifacts.length > 0) h = { ...h, artifacts: h.artifacts.slice(0, -1) }
  return build()
}

/**
 * For a compaction without a handoff: quiet, or started by the host. Over the cap, cut the oldest user
 * messages, then the original request.
 * @param {{ lang: Lang | undefined, rules: LanguageRules, notes?: string, answer?: string, previous?: Handoff, intent?: string, recent: readonly string[] }} o
 *   notes: what the model wrote after COMPACT; previous: this session's last handoff
 */
export function quietInstructions({ lang, rules, notes, answer, previous, intent, recent }) {
  const t = strings(lang)
  const orders = previous?.standing_orders ?? []
  const pending = previous?.pending ?? []
  let request = intent && capMessage(intent)
  let messages = recent.map(capMessage)
  const build = () => {
    const out = [t.quietPreamble, ...languageOrder(rules, lang)]
    /** @param {string} title @param {string} body */
    const section = (title, body) => body !== '' && out.push(`## ${title}`, body)
    section(t.language, bullets(ruleItems(rules, lang)))
    section(t.judgeNotes, notes ? fenced(notes) : '')
    section(t.lastAnswer, answer ? fenced(answer.length > ANSWER_CAP ? `[...]\n${answer.slice(-ANSWER_CAP)}` : answer) : '')
    if (orders.length + pending.length > 0) out.push(t.carriedOver)
    section(t.standing, bullets(orders))
    section(t.pending, bullets(pending))
    if (request && !messages.includes(request)) section(t.intent, fenced(request))
    section(t.recent, messages.map(fenced).join('\n\n'))
    return out.join('\n\n')
  }
  while (over(build()) && messages.length > 0) messages = messages.slice(1)
  if (over(build())) request = undefined
  return build()
}
