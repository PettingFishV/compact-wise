import { mock } from 'claude-code/testing'
import { memoryHost } from './claude-fs.js'

export const DATA = '/home/u/.claude/compact-wise'
export const LOG = `${DATA}/log.jsonl`
export const TOOL = 'mcp__compact-wise__compact_now'

type Row = { role: 'user' | 'assistant'; text: string; toolUses: never[] }
const row = (role: Row['role'], text: string): Row => ({ role, text, toolUses: [] })
type Options = { env?: Record<string, string>; isInteractive?: boolean }

/**
 * Claude Code below the plugin: a conversation, its size, and the events a session raises, in the
 * order tests/live shows them.
 */
export function claudeEngine($: any, on: any, { env, isInteractive = true }: Options = {}) {
  const disk = memoryHost(on, env)
  const clock = mock.clock(on)
  const seen = {
    questions: [] as string[], summaries: [] as string[], submitted: [] as string[], commands: [] as { command: string; args?: string }[],
    tools: [] as string[], statuses: [] as (string | undefined)[], toasts: [] as string[], asked: [] as string[],
    /** Every compaction that ran, or was refused. */
    compactions: [] as { trigger: string; instructions?: string }[],
  }
  const world = {
    verdict: 'COMPACT: all done', after: 40_000, refusal: undefined as string | undefined,
    /** The compaction throws, as when the API refuses the summary. */
    failure: undefined as string | undefined,
    id: 's1', tokens: 0, window: 1_000_000, maxTokens: 800_000, rows: [] as Row[], answer: 'Compact',
    /** /compact of an Orca chat: raises session.compact, only leaves a summary or fewer tokens, or does nothing. */
    command: 'seen' as 'seen' | 'summary' | 'smaller' | 'nothing',
    /** What the person's own Stop hooks answer. */
    stop: {} as { block?: string },
    beforeCompact: undefined as undefined | (() => Promise<unknown>),
  }
  let turns = 0
  let running: string | undefined

  on('session.id', () => ({ value: world.id }))
  on('session.root', () => ({ value: '/project' }))
  on('session.model', () => ({ value: 'test-model' }))
  on('session.info', () => ({ value: { transcriptPath: `/transcripts/${world.id}.jsonl` } }))
  on('session.messages', () => ({ value: [...world.rows] }))
  on('session.usage', (_: any, e: any) => ({
    value: {
      startedAt: 0, rateLimits: [],
      context: { tokens: world.tokens || undefined, window: world.window, ...(e.breakdown && { breakdown: { maxTokens: world.maxTokens } }) },
    },
  }))
  on('session.stop', () => ({ isTurnRunning: true }))
  on('session.state', (_: any, e: any) => ({ status: e.status }))
  on('session.end', () => ({ sessionId: world.id }))
  on('tool.register', (_: any, e: any) => {
    seen.tools.push(e.name)
    return { value: { tool: `mcp__compact-wise__${e.name}` } }
  })
  on('command.register', (_: any, e: any) => {
    seen.commands.push({ command: `+${e.name}` })
    return { value: { command: e.name } }
  })
  on('ui.status', (_: any, e: any) => { seen.statuses.push(e.text); return { value: undefined } })
  on('ui.toast', (_: any, e: any) => { seen.toasts.push(e.text); return { value: undefined } })
  on('model.fork', (_: any, e: any) => {
    seen.questions.push(e.prompt)
    const usage = { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: world.tokens, cache_creation_input_tokens: 0 }
    return { value: { isAnswered: true, text: world.verdict, usage } }
  })
  on('session.compact', async (_: any, e: any) => {
    // A plugin's call on `$`; the engine then raises the event over every plugin, the caller too.
    if (e.trigger === undefined) return $.session.compact({ trigger: 'plugin', instructions: e.instructions, messages: world.rows })
    seen.compactions.push({ trigger: e.trigger, instructions: e.instructions })
    await world.beforeCompact?.()
    if (world.failure) throw new Error(world.failure)
    if (world.refusal) return { skip: world.refusal }
    if (e.trigger === 'plugin' || e.trigger === 'manual') seen.summaries.push(e.instructions ?? '')
    if (e.trigger === 'precompute') return { messages: world.rows }
    const tokensBefore = world.tokens
    summarize()
    return { messages: world.rows, tokensBefore, tokensAfter: world.after }
  })
  on('command.run', async (_: any, e: any) => {
    seen.commands.push({ command: e.command, args: e.args })
    if (e.command !== 'compact') return {}
    // The command shows a failure in the chat and ends well.
    if (world.command === 'seen') await $.session.compact({ trigger: 'manual', instructions: e.args, messages: world.rows }).catch(() => {})
    const { tokens, rows } = world
    if (world.command === 'summary') Object.assign(summarize(), { tokens })
    if (world.command === 'smaller') Object.assign(summarize(), { rows })
    return {}
  })
  on('prompt.submit', (_: any, e: any) => {
    if (e.origin?.kind === 'plugin') seen.submitted.push(e.text)
    return { text: e.text, context: e.context, origin: e.origin }
  })
  on('classic.Stop', () => ({ ...world.stop }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('turn.step', async function* step(_: any, e: any) {
    const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: world.tokens - 10, cache_creation_input_tokens: 0, model: 'test-model' }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  on('tool.call', (_: any, e: any) => {
    if (e.tool === 'Fails') return { deny: 'no' }
    if (e.tool !== 'AskUserQuestion') return { result: 'output', text: 'output' }
    // How $.ui.ask arrives.
    const [{ question }] = e.questions
    seen.asked.push(question)
    return { result: { questions: e.questions, answers: { [question]: world.answer } } }
  })

  function summarize() {
    world.tokens = world.after
    // The older messages stay listed.
    world.rows = [...world.rows, row('user', 'This session is being continued from a previous conversation that ran out of context.')]
    return world
  }

  /** Moves the clock until the work is done: a file write waits between its tries. */
  async function pump<T>(work: Promise<T>): Promise<T> {
    let isDone = false
    const settled = work.finally(() => { isDone = true })
    settled.catch(() => {})
    for (let i = 0; i < 200 && !isDone; i += 1) await clock.advance(50)
    return settled
  }

  const talk = {
    world,
    seen,
    async prompt(text: string, by = 'person', extra: object = {}) {
      const kinds: Record<string, string> = { person: isInteractive ? 'composer' : 'sdk', mail: isInteractive ? 'composer' : 'sdk' }
      const origin = { kind: kinds[by] ?? by }
      const { context = [] } = await $.prompt.submit({ text, origin, ...(running && { turnId: running }), ...extra })
      world.rows.push(row('user', text))
      if (!running) {
        turns += 1
        running = `t${turns}`
        await $.turn.start({ text, turnId: running })
      }
      return context as string[]
    },
    async step(tokens: number, extra: object = {}) {
      world.tokens = tokens
      const stream = $.turn.step({ turnId: running ?? 't0', index: 0, model: 'test-model', messageCount: world.rows.length + 10, ...extra })
      for await (const _ of stream);
      await clock.settle()
      return []
    },
    async tool(name: string) {
      return ((await $.tool.call({ tool: name })).context ?? []) as string[]
    },
    async compactNow(args: Record<string, unknown>, from?: 'subagent') {
      const { deny, result } = await $.tool.call({ tool: TOOL, ...args, ...(from && { agentId: 'a1' }) })
      return deny === undefined ? { ok: true, text: String(result) } : { ok: false, text: deny as string }
    },
    async end(isAborted = false) {
      world.rows.push(row('assistant', 'LAST ANSWER'))
      await $.turn.complete({ turnId: running, answer: 'LAST ANSWER', durationMs: 1, isAborted, reason: isAborted ? 'aborted' : 'answer' })
      running = undefined
    },
    wait: (ms: number) => clock.advance(ms),
    /** What the host says of itself: busy also while a prompt sent during a compaction waits. */
    async state(status: 'busy' | 'idle') {
      await $.session.state({ status })
      await clock.settle()
    },
    async hostCompact(trigger = 'auto', instructions?: string) {
      return $.session.compact({ trigger, messages: world.rows, ...(instructions !== undefined && { instructions }) })
    },
    async close(reason = 'other') {
      await $.session.end({ reason })
    },
  }
  const log = async () => disk.files.get(LOG)?.text ?? ''
  return {
    ...disk,
    clock,
    talk,
    log,
    start: async () => { await pump($.session.start({ cwd: '/', surface: isInteractive ? 'terminal' : null, isInteractive })) },
    pump,
    results: async () => (await log()).split('\n').filter(Boolean).map((line) => JSON.parse(line).result as string),
  }
}
