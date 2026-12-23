import { strings } from '../../core/strings.js'
import { MIN_GAIN } from '../../core/learn.js'
import { typedText } from './typed.js'

/** @typedef {ReturnType<typeof import('./engine.js').engineOf>} Engine */
/** @typedef {import('../../core/types.d.ts').CompactResult} CompactResult */

const READ_TIMEOUT_MS = 10_000
const WARN_TOAST_MS = 10_000
/** What `$.session.messages()` returns at most, the newest. */
const MESSAGES_MAX = 4_096
/** The outcome will not change by trying again. */
const NOTHING_TO_COMPACT = /not enough messages/i
/** How the message that carries a summary starts. */
const SUMMARY = 'This session is being continued'

/**
 * One conversation, as core sees it.
 * @param {object} o
 * @param {() => Engine} o.engine the newest `$`
 * @param {import('../../core/types.d.ts').Files} o.files
 * @param {string} o.dataDir
 * @param {string} o.id
 * @param {string} o.project
 * @param {boolean} o.interactive a person is at a terminal
 * @param {boolean} o.orca a person is at an Orca chat, which runs this session headless
 * @param {import('../../core/types.d.ts').Lang | undefined} o.lang
 * @param {(state: 'idle' | 'queued' | 'compacting') => void} o.onState
 */
export function claudeSession({ engine, files, dataDir, id, project, interactive, orca, lang, onState }) {
  const t = strings(lang)
  const intentFile = `${dataDir}/${id}/intent.md`
  /** Prompts of this process that nobody typed and whose text does not show it. @type {Set<string>} */
  const injected = new Set()
  /** @type {{ model: string, limit: number } | undefined} */
  let window
  let transcript = ''
  let hasStepped = false
  /** The compaction core asked for. @type {{ instructions: string, result?: import('claude-code').SessionCompactResult, error?: unknown, isStopped?: boolean } | undefined} */
  let own

  /** @template T @param {Promise<T>} work @returns {Promise<T>} */
  function inTime(work) {
    /** @type {import('claude-code').Timer | undefined} */
    let timer
    const late = new Promise((_, reject) => {
      timer = engine().clock.after(READ_TIMEOUT_MS, () => reject(new Error('the host did not answer')))
    })
    return /** @type {Promise<T>} */ (Promise.race([work, late])).finally(() => timer?.cancel())
  }

  async function readUsage() {
    const { context } = await inTime(engine().session.usage({ breakdown: 'summary' }))
    // The compaction window, which /context measures against; it may be smaller than the model's.
    const limits = [context.window, context.breakdown?.maxTokens].filter((n) => n !== undefined && n > 0)
    if (limits.length === 0) return undefined
    const model = await engine().session.model()
    window = { model, limit: Math.min(.../** @type {number[]} */ (limits)) }
    return { tokens: context.tokens, ...window }
  }

  /** @param {number} tokens @param {string} model @param {number} limit */
  const usageOf = (tokens, model, limit) => ({ tokens, model, limit, shownOf: limit })

  /** @returns {Promise<{ role: string, text: string }[]>} */
  const messages = () => inTime(engine().session.messages())

  async function refreshTranscript() {
    transcript = (await engine().session.info()).transcriptPath
  }

  /** @param {readonly { role: string, text: string }[]} rows */
  async function intentOf(rows) {
    // Saved at the first compaction: afterwards the transcript no longer starts with it.
    const saved = await files.read(intentFile).catch(() => undefined)
    if (saved) return saved
    const opening = rows.find((row) => row.role === 'user' && row.text.trim() !== '')
    const isWhole = rows.length < MESSAGES_MAX && !opening?.text.startsWith(SUMMARY)
    const first = isWhole ? typedIn(rows)[0] : undefined
    if (first) await files.write(intentFile, first).catch(() => {})
    return first
  }

  /** @param {readonly { role: string, text: string }[]} rows */
  const typedIn = (rows) => rows
    .filter((row) => row.role === 'user' && !injected.has(row.text.trim()))
    .map((row) => typedText(row.text))
    .filter(Boolean)

  /** Size of the conversation and the summaries in it, where the host can tell; its older messages stay listed. */
  async function measure() {
    const [rows, usage] = await Promise.all([messages().catch(() => []), inTime(engine().session.usage()).catch(() => undefined)])
    return { summaries: rows.filter((row) => row.text.startsWith(SUMMARY)).length, tokens: usage?.context.tokens ?? 0 }
  }

  /**
   * Orca chats are headless, where only the /compact command compacts.
   * @param {NonNullable<typeof own>} run
   * @returns {Promise<CompactResult>}
   */
  async function compactByCommand(run) {
    const was = await measure()
    await engine().command.run({ command: 'compact', args: run.instructions })
    // The command reports a failed compaction to the chat only.
    if (run.error !== undefined) throw run.error
    if (run.result) return outcome(run, run.result, false)
    // Another plugin can answer session.compact before our hook sees it.
    const is = await measure()
    if (is.summaries > was.summaries) return { ok: true }
    if (is.tokens > 0 && is.tokens < was.tokens - MIN_GAIN) return { ok: true, after: is.tokens }
    return { ok: true, unconfirmed: true }
  }

  /** @param {NonNullable<typeof own>} run @param {import('claude-code').SessionCompactResult} result @param {boolean} retry @returns {CompactResult} */
  const outcome = (run, result, retry) => (result.skip === undefined
    ? { ok: true, after: result.tokensAfter }
    : { ok: false, retry: retry && !NOTHING_TO_COMPACT.test(result.skip), aborted: run.isStopped === true, reason: result.skip })

  /** @type {import('../../core/types.d.ts').Session} */
  const session = {
    id,
    project,
    interactive: interactive || orca,
    subagent: false,

    async usage() {
      const read = await readUsage()
      return read?.tokens === undefined ? undefined : usageOf(read.tokens, read.model, read.limit)
    },

    async userTexts() {
      const rows = await messages()
      return { first: await intentOf(rows), recent: typedIn(rows) }
    },

    lastAnswer: async () => (await messages()).findLast((row) => row.role === 'assistant' && row.text.trim() !== '')?.text,

    async ask(question, signal) {
      // No effort: another level can cost a cache write of the whole conversation.
      const reply = await engine().model.fork({ prompt: question }, { signal })
      if (!reply.isAnswered) throw new Error(reply.reason)
      const { usage } = reply
      return {
        text: reply.text,
        usage: { input: usage.input_tokens, cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens, output: usage.output_tokens },
      }
    },

    async compact({ instructions = '' }) {
      /** @type {NonNullable<typeof own>} */
      const run = { instructions: instructions.trim() }
      own = run
      try {
        return orca ? await compactByCommand(run) : outcome(run, await engine().session.compact({ instructions: run.instructions }), true)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return { ok: false, retry: !NOTHING_TO_COMPACT.test(reason), aborted: run.isStopped === true, reason }
      } finally {
        if (own === run) own = undefined
      }
    },

    async submit(text) {
      const { drop } = await engine().prompt.submit({ text })
      if (drop !== undefined) throw new Error(drop)
    },

    // An Orca chat shows no dialog.
    ...(interactive && {
      confirm: async (/** @type {string} */ text) => (await engine().ui.ask(text, { options: [t.yes, t.no], header: 'compact' })) === t.yes,
    }),

    status({ state, text }) {
      onState(state)
      engine().ui.status(state === 'idle' ? undefined : text)
    },

    notify: (text, level) => engine().ui.toast(text, level === 'warn' ? { timeoutMs: WARN_TOAST_MS } : undefined),

    historyHint: () => (transcript ? t.history(transcript) : undefined),
  }

  return {
    session,
    refreshTranscript,
    /** A person pressed stop: the compaction core asked for, if one runs, then fails for that reason. */
    noteStop: () => { if (own) own.isStopped = true },
    /** @param {string} text a prompt nobody typed */
    noteInjected: (text) => void injected.add(text.trim()),
    /**
     * Whether this compaction is the one core asked for; the host may wrap the instructions.
     * @param {import('claude-code').SessionCompactInput} e
     */
    ownRun: (e) => (own && (e.trigger === 'plugin' || e.trigger === 'manual') && (e.instructions ?? '').includes(own.instructions) ? own : undefined),
    /**
     * Size of a main request.
     * @param {import('claude-code').TurnUsage} usage
     */
    async stepUsage(usage) {
      const model = await engine().session.model()
      if (window?.model !== model) await readUsage()
      const tokens = usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
      // Core tells a new conversation by its first request. The event's messageCount has the reminders in it, 11 at the start.
      const count = hasStepped ? undefined : (await messages()).length
      hasStepped = true
      return window && { ...usageOf(tokens, usage.model || model, window.limit), messages: count }
    },
  }
}
