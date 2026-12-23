import { join } from 'node:path'
import { getAgentDir } from '@earendil-works/pi-coding-agent'
import { invalidKeys, isText, resolveConfig } from '../../core/config.js'
import { createController } from '../../core/controller.js'
import { writeLog } from '../../core/log.js'
import { TOOL, compactTool } from '../../core/schema.js'
import { nodeFiles } from '../node-files.js'
import { typedText } from '../typed-text.js'
import { RECALL, recall, recallTool } from './recall.js'
import { NAME, createSession, handoffAsSummary } from './session.js'

/** Pi's summarizer cuts each tool result here. */
const TOOL_RESULT_CHARS = 2_000

/** The settings only Pi has. @type {Parameters<typeof invalidKeys>[1]} */
const OWN = {
  dataDir: isText,
  strategy: (v) => v === 'summary' || v === 'handoff',
  recall: (v) => typeof v === 'boolean',
  status: (v) => typeof v === 'boolean',
}

/** @param {string} dataDir @returns {import('../../core/types.d.ts').Host} */
const createHost = (dataDir) => ({
  id: 'pi',
  caps: { instructions: true, toolResultChars: TOOL_RESULT_CHARS, exactAfter: false, learnFromHostCompaction: true },
  now: Date.now,
  after(ms, run) {
    const timer = setTimeout(run, ms)
    timer.unref()
    return () => clearTimeout(timer)
  },
  files: nodeFiles,
  dataDir: dataDir.replaceAll('\\', '/'),
})

/** @param {string} text */
const result = (text, more = {}) => ({ content: [{ type: 'text', text }], details: undefined, ...more })

/** Pi loads this anew for every session. @param {import('./types.d.ts').Api} pi */
export default function evercontext(pi) {
  /** @type {import('./session.js').Live | undefined} */
  let live
  /** @type {ReturnType<typeof createSession> | undefined} */
  let session
  /** @type {import('../../core/types.d.ts').SessionControl | undefined} */
  let control
  let isHandoffSummary = false
  /** What the turn reported to core began with. @type {'run' | 'compaction' | undefined} */
  let open
  /** The person's own words, not another extension's. */
  let isTyped = true
  /** @type {readonly string[]} */
  let hidden = []

  /** Handlers run only in a session of ours. @template {keyof import('./types.d.ts').Events} K @param {K} event @param {(event: import('./types.d.ts').Events[K], on: { control: NonNullable<typeof control>, live: NonNullable<typeof live>, session: NonNullable<typeof session> }) => unknown} handler */
  const on = (event, handler) => pi.on(event, (e, ctx) => {
    if (!control || !live || !session) return undefined
    live.ctx = ctx
    return handler(e, { control, live, session })
  })
  /** @param {NonNullable<typeof open>} what */
  function begin(what) {
    if (!open) control?.turnStart('other')
    open = what === 'run' ? 'run' : (open ?? what)
  }
  /** @param {NonNullable<typeof open>} what @param {boolean} aborted */
  function end(what, aborted) {
    if (open !== what) return
    open = undefined
    control?.turnEnd({ aborted })
  }

  pi.on('session_start', async (_event, ctx) => {
    const input = pi.getSettings()?.[NAME] ?? {}
    const host = createHost(typeof input.dataDir === 'string' && input.dataDir ? input.dataDir : join(getAgentDir(), NAME))
    await writeLog(host, { result: 'loaded' })
    const resolved = resolveConfig(input)
    resolved.invalid.push(...invalidKeys(input, OWN))
    const tool = compactTool(resolved.config)
    const own = { recall: input.recall !== false, status: input.status !== false }
    const next = { ctx, sent: undefined, compacting: undefined, stopped: undefined, started: undefined }
    const made = createSession(pi, next, own)
    // pi-subagents: short-lived.
    if (!tool || !made.interactive || process.env.PI_SUBAGENT_CHILD === '1') return
    live = next
    session = made
    isHandoffSummary = input.strategy === 'handoff'
    const opened = createController(host, resolved).open(made)
    control = opened

    pi.registerTool({
      ...tool,
      label: 'Compact now',
      promptSnippet: 'Compact the context at a finished step, with a handoff you write',
      async execute(_id, args) {
        const { ok, text } = await opened.compactNow(args)
        // Alone in its batch the call ends the turn, without a request just to say so.
        return result(text, ok ? { terminate: true } : {})
      },
    })
    if (own.recall) pi.registerTool({ ...recallTool, execute: async (_id, args, _signal, _onUpdate, { sessionManager }) => result(recall(sessionManager.getEntries(), args ?? {})) })
    // After /reload Pi restores the old set of active tools, which can miss new ones.
    const active = pi.getActiveTools()
    const missing = [TOOL, ...(own.recall ? [RECALL] : [])].filter((name) => !active.includes(name))
    if (missing.length > 0) pi.setActiveTools([...active, ...missing])
    pi.registerCommand(NAME, {
      description: 'Show the context size and the lines it is compared with; "now" compacts at once.',
      handler: async (args, { ui }) => ui.notify(`${NAME}: ${await opened.command(args ?? '')}`, 'info'),
    })
  })
  on('session_shutdown', ({}, { control }) => control.close())

  // ---- turns ----

  on('input', ({ text, source }, { control, live }) => {
    isTyped = source !== 'extension' && typedText(text) !== undefined
    // While idle a handler may still swallow it: before_agent_start tells.
    if (isTyped && !live.ctx.isIdle()) control.turnStart('person')
  })
  on('before_agent_start', ({ messageType, prompt = '', systemPromptOptions }, { control }) => {
    hidden = [...(systemPromptOptions?.hiddenTools ?? [])]
    const typed = messageType === 'user' && isTyped ? typedText(prompt) : undefined
    const lines = typed === undefined ? control.lines() : control.personPrompt(typed)
    return lines.length > 0 ? { message: { customType: `${NAME}-note`, content: lines.join('\n\n'), display: false } } : undefined
  })
  on('agent_start', ({}, { live }) => {
    begin('run')
    live.started?.()
    live.started = undefined
  })
  on('agent_settled', ({ aborted }) => end('run', aborted))
  // The person is at work: the quiet period starts again.
  on('user_bash', () => {
    if (open) return
    begin('run')
    end('run', false)
  })

  // ---- requests ----

  on('context_with_system', ({ messages }, { live }) => {
    live.sent = { messages: messages.slice(), prompt: live.ctx.getSystemPrompt(), hidden }
  })
  on('turn_end', ({ message, toolResults }, { control, live, session }) => {
    if (message.role !== 'assistant' || !live.sent) return
    const { usage, stopReason = '' } = message
    if (['error', 'aborted'].includes(stopReason)) {
      live.sent = undefined
      return
    }
    live.sent = { ...live.sent, answer: message, results: toolResults }
    const tokens = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0)
    control.step({ ...session.sizeOf(tokens), messages: live.sent.messages.length })
  })
  on('tool_result', ({ toolName, parentToolCallId, content, structuredContent }, { control }) => {
    // A nested call answers a script, not the model.
    if (parentToolCallId) return undefined
    control.toolResult(toolName)
    // It ends the turn: nothing reads a line there.
    const lines = toolName === TOOL ? [] : control.lines()
    if (lines.length === 0) return undefined
    // In the result, so that the cached prefix stays.
    return { content: [...content, { type: 'text', text: lines.join('\n\n') }], ...(structuredContent !== undefined && { structuredContent }) }
  })
  // Another model or branch has another cache.
  on('model_select', ({}, { live }) => { live.sent = undefined })
  on('session_tree', ({}, { live }) => { live.sent = undefined })

  // ---- compactions ----

  on('session_before_compact', (event, { live }) => {
    if (live.compacting) {
      live.stopped = event.signal
      return isHandoffSummary ? handoffAsSummary(live.compacting, event) : undefined
    }
    begin('compaction')
    return undefined
  })
  on('session_compact', ({ compactionEntry }, { control, live }) => {
    live.sent = undefined
    control.hostCompacted({ before: compactionEntry?.tokensBefore })
    end('compaction', false)
  })
  on('session_compact_failed', () => end('compaction', false))
}
