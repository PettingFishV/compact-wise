import { typedTexts } from '../typed-text.js'
import { nodeFiles } from '../node-files.js'
import { askPrivately } from './ask.js'
import { RECALL, textOf } from './recall.js'

/** @typedef {import('./types.d.ts').Api} Api */
/** @typedef {import('./types.d.ts').Context} Context */
/** @typedef {import('../../core/types.d.ts').CompactResult} CompactResult */

export const NAME = 'compact-wise'

/** Pi's defaults: `getSettings` returns only what the user set. */
const RESERVE_TOKENS = 16_384
const KEEP_RECENT_TOKENS = 20_000
/** Pi names no codes. */
const FINAL = /nothing to compact|already compacted|cancelled|stale|no model/i
/** Messages typed during a compaction are sent when it ends; they come before our continuation. */
const TYPED_FIRST_MS = 100
const START_TIMEOUT_MS = 30_000

/** @param {Api} pi @param {Context} ctx */
function compactionSettings(pi, { model }) {
  const own = pi.getSettings()?.compaction
  const forModel = own?.modelOverrides?.[`${model?.provider}/${model?.id}`]
  return {
    reserve: forModel?.reserveTokens ?? own?.reserveTokens ?? RESERVE_TOKENS,
    keepRecent: forModel?.keepRecentTokens ?? own?.keepRecentTokens ?? KEEP_RECENT_TOKENS,
  }
}

/**
 * State the events and the session share.
 * @typedef {object} Live
 * @property {Context} ctx of the last event
 * @property {import('./ask.js').Sent | undefined} sent
 * @property {import('../../core/types.d.ts').CompactRequest | undefined} compacting ours
 * @property {AbortSignal | undefined} stopped fires when a person stops our compaction; an error's text cannot tell that from a timeout
 * @property {(() => void) | undefined} started called when a run starts
 */

/**
 * @param {Api} pi
 * @param {Live} live
 * @param {{ recall: boolean, status: boolean }} options
 * @returns {import('../../core/types.d.ts').Session & { sizeOf(tokens: number): import('../../core/types.d.ts').Usage }}
 */
export function createSession(pi, live, options) {
  const { sessionManager, mode, hasUI } = live.ctx

  /** @param {number} tokens */
  function sizeOf(tokens) {
    const { ctx, sent } = live
    // A virtual model has no price of its own; the answer names the one it chose.
    const model = ctx.modelRegistry.find(sent?.answer?.provider, sent?.answer?.model) ?? ctx.model
    const window = ctx.getContextUsage()?.contextWindow ?? ctx.model?.contextWindow ?? 0
    const { cost } = model ?? {}
    return {
      tokens,
      limit: window - compactionSettings(pi, ctx).reserve,
      shownOf: window,
      model: model?.id,
      // All zero for a local model, which core takes as unknown.
      price: cost && { input: cost.input, cacheRead: cost.cacheRead },
    }
  }

  return {
    id: sessionManager.getSessionId(),
    project: sessionManager.getCwd() || process.cwd(),
    // The others end with the turn.
    interactive: mode === 'tui' || mode === 'rpc',
    subagent: false,
    sizeOf,
    // null right after a compaction.
    async usage() {
      const tokens = live.ctx.getContextUsage()?.tokens
      return typeof tokens === 'number' ? sizeOf(tokens) : undefined
    },
    head() {
      const active = new Set(pi.getActiveTools())
      const tools = pi.getAllTools().filter((tool) => active.has(tool.name)).map((tool) => [tool.name, tool.description, tool.parameters])
      return { chars: live.ctx.getSystemPrompt().length + JSON.stringify(tools).length, kept: compactionSettings(pi, live.ctx).keepRecent }
    },

    // The branch keeps compacted messages.
    userTexts: async () => typedTexts(
      sessionManager.getBranch().flatMap(({ type, message }) => (type === 'message' && message?.role === 'user' ? [textOf(message.content)] : [])),
    ),
    // Within what Pi keeps verbatim.
    lastAnswer: async () => undefined,

    async ask(question, signal) {
      const { ctx, sent } = live
      if (!sent?.answer) return undefined
      const { content, usage, provider, model, responseModel } = await askPrivately(ctx, pi.getSettings() ?? {}, sent, question, signal)
      // Numbers only: Pi's footer and /session then count the cost.
      if (usage && usage.totalTokens > 0) pi.appendUsage({ kind: `${NAME}-judge`, provider, model: responseModel ?? model, usage })
      return { text: textOf(content), usage: usage && { input: usage.input, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, output: usage.output } }
    },

    async compact(request) {
      const { ctx } = live
      // Pi would stop the run first.
      if (!ctx.isIdle()) return { ok: false, retry: true, aborted: false, reason: 'the agent is busy' }
      live.compacting = request
      const typedFirst = () => new Promise((resolve) => { setTimeout(resolve, TYPED_FIRST_MS) })
      // The only way to stop Pi's compaction.
      const stop = () => ctx.abort()
      request.signal.addEventListener('abort', stop, { once: true })
      try {
        await new Promise((resolve, reject) => {
          ctx.compact({ customInstructions: request.instructions, onComplete: () => resolve(undefined), onError: reject })
        })
        await typedFirst()
        return { ok: true }
      } catch (error) {
        const { message } = /** @type {Error} */ (error)
        const aborted = live.stopped?.aborted === true && !request.signal.aborted
        await typedFirst()
        return { ok: false, retry: !FINAL.test(message), aborted, reason: message }
      } finally {
        live.compacting = undefined
        live.stopped = undefined
        request.signal.removeEventListener('abort', stop)
      }
    },

    // `sendMessage` reports nothing, so the start of the run is the receipt.
    submit: (text) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Pi started no turn')), START_TIMEOUT_MS)
      live.started = () => {
        clearTimeout(timer)
        resolve()
      }
      // Pi queues it behind a run that began meanwhile.
      if (!live.ctx.isIdle()) live.started()
      pi.sendMessage({ customType: `${NAME}-continuation`, content: text, display: false }, { deliverAs: 'followUp', triggerTurn: true })
    }),

    ...(hasUI && { confirm: (/** @type {string} */ text) => live.ctx.ui.confirm(NAME, text) }),
    ...(options.status && { status: (/** @type {import('../../core/types.d.ts').StatusView} */ { text }) => live.ctx.ui.setStatus(NAME, text) }),
    notify: (text, level) => live.ctx.ui.notify(`${NAME}: ${text}`, level === 'warn' ? 'warning' : 'info'),
    historyHint() {
      if (options.recall) return `Text from before the compaction: search it with ${RECALL}.`
      const file = sessionManager.getSessionFile()
      return file && `Text from before the compaction is in the session file: ${file.replaceAll('\\', '/')}`
    },
  }
}

/** The handoff as the summary, without a summarizer call. @param {import('../../core/types.d.ts').CompactRequest | undefined} request @param {import('./types.d.ts').Events['session_before_compact']} event */
export async function handoffAsSummary(request, { preparation: { firstKeptEntryId, tokensBefore } }) {
  const file = request?.handoffFile
  const summary = file && (await nodeFiles.read(file).catch(() => undefined))
  return summary ? { compaction: { summary, firstKeptEntryId, tokensBefore, details: { [NAME]: { file } } } } : undefined
}
