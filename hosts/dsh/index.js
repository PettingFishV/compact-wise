import { homedir } from 'node:os'
import { join } from 'node:path'
import { invalidKeys, isText, resolveConfig } from '../../core/config.js'
import { createController } from '../../core/controller.js'
import { writeLog } from '../../core/log.js'
import { compactTool } from '../../core/schema.js'
import { nodeFiles } from '../node-files.js'
import { typedText } from '../typed-text.js'
import { createSession, isSubagent, NAME, pluginMessage, textOf } from './session.js'

/** @typedef {import('./types.d.ts').Agent} Agent */
/** @typedef {import('./types.d.ts').Message} Message */

export const name = NAME
// Not `compaction`: presets mount it out of this plugin's sight (see engineOf).
export const inject = ['tools', 'tokenMeter', 'llm', 'agents']

/**
 * A main agent as core sees it.
 * @typedef {object} Entry
 * @property {Agent} agent
 * @property {ReturnType<typeof createSession>} session
 * @property {import('../../core/types.d.ts').SessionControl} control
 * @property {'person' | 'turn' | 'compaction' | undefined} open what the turn reported to core began with
 * @property {boolean} running the host runs a turn
 * @property {boolean} aborted a person stopped it
 * @property {boolean} compacting the engine works for us
 * @property {boolean} measured
 * @property {Set<string>} waiting typed messages no turn has taken yet
 */

/** What the person typed; undefined for any other message. @param {Message} message */
const typedIn = (message) => (message.source?.kind === 'user' ? typedText(textOf(message.content)) : undefined)

/**
 * @param {import('./types.d.ts').Context} ctx
 * @param {{ dataDir?: string } & Record<string, unknown>} [options] the row's config
 */
export function apply(ctx, options = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  /** @type {import('../../core/types.d.ts').Host} */
  const host = {
    id: 'dsh',
    caps: { instructions: false, exactAfter: true, learnFromHostCompaction: false },
    now: Date.now,
    after(ms, run) {
      const timer = setTimeout(run, ms)
      // A waiting question must not hold the process.
      timer.unref()
      return () => clearTimeout(timer)
    },
    files: nodeFiles,
    dataDir: (isText(options.dataDir) && options.dataDir ? options.dataDir : join(home, NAME)).replaceAll('\\', '/'),
  }
  void writeLog(host, { result: 'loaded' })
  const resolved = resolveConfig(options)
  resolved.invalid.push(...invalidKeys(options, { dataDir: isText }))
  const controller = createController(host, resolved)
  /** @type {Map<string, Entry>} */
  const entries = new Map()

  /** @param {Agent | undefined} agent @returns {Entry | undefined} undefined for subagents: nothing they do concerns the main session */
  function entryOf(agent) {
    if (!agent?.session || isSubagent(agent)) return undefined
    const { id } = agent.session
    let entry = entries.get(id)
    if (!entry) {
      const session = createSession(ctx, agent, home)
      const compact = session.compact
      session.compact = async (request) => {
        made.compacting = true
        try {
          return await compact(request)
        } finally {
          made.compacting = false
        }
      }
      /** @type {Entry} */
      const made = {
        agent, session, control: controller.open(session), open: undefined, running: false, aborted: false, compacting: false, measured: false, waiting: new Set(),
      }
      entry = made
      entries.set(id, entry)
    }
    return entry
  }

  /** @param {Entry} entry @param {NonNullable<Entry['open']>} what @param {'person' | 'other'} by */
  function begin(entry, what, by) {
    // While their /compact runs a person takes over; they do not speak into a turn.
    if (entry.open === 'compaction' && by === 'person') end(entry, false)
    if (!entry.open) entry.control.turnStart(by)
    // The compaction's end must not close a turn that began before it.
    entry.open = entry.open && what === 'compaction' ? entry.open : what
  }
  /** @param {Entry} entry */
  function measure(entry) {
    const usage = entry.session.measure()
    if (!usage) return
    // Tells a new conversation from a resumed one, which matters only once.
    if (!entry.measured) usage.messages = entry.agent.session.deriveMessages().length
    entry.measured ||= usage.tokens > 0
    entry.control.step(usage)
  }
  /** @param {Entry} entry @param {boolean} aborted */
  function end(entry, aborted) {
    if (!entry.open) return
    entry.open = undefined
    entry.control.turnEnd({ aborted })
  }

  // A turn starts right after an insert, or, during a compaction, once that ends: core must know now.
  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const entry = entryOf(agent)
    if (!entry || typedIn(message) === undefined) return
    entry.waiting.add(message.id)
    // During a turn it waits for its own, or for the next step (see pre-step).
    if (!entry.running) begin(entry, 'person', 'person')
  })
  ctx.on('agent/inbox/claimed', ({ agent, message }) => void entryOf(agent)?.waiting.delete(message.id))
  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    const entry = entryOf(agent)
    if (!entry?.waiting.delete(message.id)) return
    if (entry.open === 'person' && entry.waiting.size === 0) end(entry, false)
  })

  ctx.on('session/event', ({ id }, event) => {
    const entry = entryOf(ctx.agents.get(id))
    if (!entry) return
    switch (event.type) {
      case 'turn/start':
        Object.assign(entry, { running: true, aborted: false })
        begin(entry, 'turn', entry.waiting.size > 0 ? 'person' : 'other')
        break
      case 'turn/end': {
        const { reason } = event.data
        entry.running = false
        // The host knows no size before its first answer, so a first turn of one request had none to report.
        if (!entry.measured) measure(entry)
        end(entry, reason?.kind === 'aborted' && reason.reason?.kind === 'user')
        break
      }
      case 'compaction/start':
        // Between turns: a person's /compact.
        if (event.data.turn === null && !entry.compacting) begin(entry, 'compaction', 'other')
        break
      case 'compaction/end':
        if (!event.data.error) {
          if (entry.compacting) entry.session.compacted()
          entry.control.hostCompacted({ after: entry.session.measure()?.tokens })
        }
        if (entry.open === 'compaction') end(entry, false)
        break
    }
  })
  ctx.on('session/disposed', ({ id }) => {
    entries.get(id)?.control.close()
    entries.delete(id)
  })
  ctx.effect(() => () => {
    for (const { control } of entries.values()) control.close()
    entries.clear()
  }, `${NAME}: sessions`)

  const tool = compactTool(resolved.config)
  if (!tool) return

  ctx.on('tools/result', ({ agent, name: tool, parent }) => {
    // A nested call answers a program, not the model.
    if (!parent) entryOf(agent)?.control.toolResult(tool)
  })

  // Outermost, so that the engine's own compaction in this step comes first.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    const entry = entryOf(payload.agent)
    if (!entry || decision.kind === 'reject' || payload.signal?.aborted) return decision
    const typed = payload.messages.map(typedIn).filter((text) => text !== undefined)
    const lines = typed.length > 0 ? entry.control.personPrompt(typed.join('\n\n')) : []
    try {
      measure(entry)
    } catch (error) {
      ctx.logger?.warn?.(`${NAME}: ${error}`)
    }
    // The first step answers the person; a steer line is for a turn that goes on.
    if (typed.length === 0 || payload.step > 1) lines.push(...entry.control.lines())
    return lines.length > 0 ? { ...decision, messages: [...decision.messages, pluginMessage(lines.join('\n\n'))] } : decision
  }, { prepend: true })

  ctx.effect(() => ctx.tools.register({
    ...tool,
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(args, { agent }) {
      const entry = entryOf(agent)
      // A subagent's session: core has the words for it.
      const control = entry?.control ?? controller.open(createSession(ctx, agent, home))
      return (await control.compactNow(args)).text
    },
  }), `${NAME}: ${tool.name}`)

  // Not every app has slash commands.
  ctx.inject(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      definitionId: NAME,
      name: NAME,
      description: 'Show the context size and the lines it is compared with; "now" compacts at once.',
      input: { hint: '[now]' },
      async handler({ agent, rawInput }) {
        const entry = entryOf(agent)
        if (!entry) return { kind: 'error', text: `${NAME}: main sessions only` }
        return { kind: 'success', text: await entry.control.command(rawInput ?? '') }
      },
    }), `${NAME}: command`)
  })
}
