// dsh as the adapter sees it. Events come in the order the agent loop of 0.3.0-rc.4 emits them.
import { apply } from '../../hosts/dsh/index.js'
import { createUserMessage } from './dsh-llm.js'

/** @typedef {import('../../hosts/dsh/types.d.ts').Message} Message */
/** @typedef {import('../../hosts/dsh/types.d.ts').SessionEvent} SessionEvent */
/** @typedef {import('./world.js').World} World */

const CODES = { overloaded: 'summary', stopped: 'cancelled' }

/** @param {string} text */
export const typed = (text) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
/** @param {Message} message */
const textOf = ({ content }) => /** @type {{ text: string }[]} */ (content).map((block) => block.text).join('\n')

/**
 * @param {World} world
 * @param {{ options?: Record<string, unknown>, header?: Record<string, unknown>, services?: Record<string, unknown>, engine?: boolean }} [o]
 */
export function startDsh(world, { options, header = {}, services = {}, engine = true } = {}) {
  /** @type {Map<string, Function[]>} */
  const listeners = new Map()
  /** @type {(() => void)[]} */
  const undo = []
  /** @type {Map<string, any>} */
  const tools = new Map()
  /** @type {Map<string, any>} */
  const commands = new Map()
  /** @type {SessionEvent[]} */
  const events = []
  /** @type {{ message: Message, wakes: boolean }[]} */
  let inbox = []
  /** Taken by the turn that just started. @type {Message[]} */
  let claimed = []
  let hasAnswered = false
  /** @type {any[]} */
  const requests = []
  /** @type {string[]} */
  const logged = []
  let isRunning = false
  let isMaintained = false
  let step = 0

  /** @param {string} event @param {unknown[]} args */
  const emit = (event, ...args) => { for (const run of listeners.get(event) ?? []) run(...args) }
  /** @param {string} type @param {object} [data] */
  function record(type, data = {}) {
    const event = { type, data }
    events.push(event)
    isAppending = true
    emit('session/event', agent.session, event)
    isAppending = false
  }
  /** @param {Message} message @param {boolean} wakes */
  function insert(message, wakes) {
    if (isAppending) throw new Error('session append cannot reenter')
    inbox.push({ message, wakes })
    emit('agent/inbox/inserted', { agent, message })
    if (wakes) wake()
  }
  function claim() {
    const taken = inbox.map((item) => item.message)
    inbox = []
    for (const message of taken) emit('agent/inbox/claimed', { agent, message })
    claimed.push(...taken)
  }
  // The first step claims in the same tick.
  function wake() {
    if (isRunning || isMaintained || !inbox.some((item) => item.wakes)) return
    isRunning = true
    step = 0
    record('turn/start', { turn: 1 })
    claim()
  }

  let isAppending = false
  const agent = {
    session: {
      id: 's1',
      header: { cwd: '/p', ...header },
      requestHeader: () => ({ config: { provider: 'deepseek', model: 'deepseek-chat', maxTokens: 8_000, effort: 'high' }, tools: [{ name: 'bash' }] }),
      deriveMessages: () => events.filter((e) => e.type === 'user/message').map((e) => ({ role: 'user', content: e.data.content })),
      toolHistory: () => 'TOOL HISTORY',
      snapshotEvents: () => events,
    },
    /** @param {Message} message */
    followup(message) {
      if (message.source?.kind !== 'user') world.submitted.push(textOf(message))
      insert(message, true)
    },
    /** @param {Message} message */
    inject: (message) => insert(message, false),
  }

  const compaction = {
    config: { thresholdRatio: 0.8 },
    /** @param {unknown} _agent @param {AbortSignal} signal */
    async compactNow(_agent, signal) {
      if (isRunning) throw Object.assign(new Error('the agent is busy'), { code: 'busy' })
      isMaintained = true
      world.compacted.push(world.tokens)
      try {
        const outcome = await Promise.race([
          world.nextOutcome(),
          new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }) }),
        ])
        if (outcome === 'nothing') return null
        record('compaction/start', { turn: null })
        if (typeof outcome === 'string') {
          record('compaction/end', { error: outcome })
          throw Object.assign(new Error(outcome), { code: CODES[/** @type {keyof typeof CODES} */ (outcome)] })
        }
        world.tokens = outcome.after
        record('compaction/end')
        // It flushes the log.
        await undefined
        return {}
      } finally {
        isMaintained = false
        // Before the caller hears how it ended.
        wake()
      }
    },
  }
  const mounted = new Map(Object.entries({ ...(engine ? { compaction } : {}), ...services }))

  /** @type {any} */
  const ctx = {
    /** @param {string} event @param {Function} run @param {{ prepend?: boolean }} [o] */
    on(event, run, { prepend = false } = {}) {
      const list = listeners.get(event) ?? []
      listeners.set(event, prepend ? [run, ...list] : [...list, run])
    },
    /** @param {() => () => void} run */
    effect: (run) => void undo.push(run()),
    /** @param {string[]} names @param {(scope: unknown) => void} use */
    inject(names, use) { if (names.every((name) => name in ctx)) use(ctx) },
    /** @param {string} name */
    get: (name) => mounted.get(name),
    agents: { get: (/** @type {string} */ id) => (id === agent.session.id ? agent : undefined) },
    tokenMeter: {
      // Both fields come with the first answer.
      contextPressure: () => (hasAnswered ? { pressureTokens: world.tokens, contextWindow: 1_000_000 } : {}),
      measure: () => ({ totalTokens: world.tokens }),
    },
    llm: {
      /** @param {any} request */
      async* stream(request) {
        requests.push(request)
        world.asked.push(textOf(request.messages.at(-1)))
        yield { text: world.nextAnswer() }
        yield { usage: { inputTokens: 10, cacheReadTokens: 900, outputTokens: 5 } }
        yield { finish: { kind: 'stop' } }
      },
    },
    tools: {
      /** @param {{ name: string }} tool */
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
      /** @param {string} name */
      get: (name) => tools.get(name),
    },
    commands: {
      /** @param {{ name: string }} command */
      register(command) {
        commands.set(command.name, command)
        return () => commands.delete(command.name)
      },
    },
    logger: {
      /** @param {string} text */ info: (text) => logged.push(`info: ${text}`),
      /** @param {string} text */ warn: (text) => logged.push(`warn: ${text}`),
    },
  }
  if (services.commands === null) delete ctx.commands
  const listen = () => apply(ctx, { dataDir: world.dir, ...options })
  listen()

  return {
    ctx, agent, tools, commands, requests, logged, events, record, emit, listen,
    waiting: () => inbox.map((item) => textOf(item.message)),
    isRunning: () => isRunning,

    /** @param {string} text */
    type: (text) => agent.followup(typed(text)),
    /** One request of the main loop; returns what the plugin added to it. @param {number} tokens */
    async step(tokens) {
      world.tokens = tokens
      hasAnswered ||= step > 0
      step += 1
      claim()
      const messages = claimed.splice(0)
      const payload = { agent, messages, step, turn: 1 }
      let run = async () => /** @type {any} */ ({ kind: 'enter', messages })
      for (const listener of [...(listeners.get('agent/pre-step') ?? [])].reverse()) {
        const inner = run
        run = () => listener(payload, inner)
      }
      const decision = await run()
      for (const message of decision.messages) record('user/message', message)
      return decision.messages.filter((/** @type {Message} */ m) => m.source?.kind !== 'user').map(textOf).join('\n')
    },
    /** @param {string} name @param {object} [exec] */
    tool(name, exec) {
      hasAnswered = true
      emit('tools/result', { agent, name, ...exec })
    },
    /** @param {object} args @returns {Promise<string>} */
    async compactNow(args) {
      hasAnswered = true
      const text = await tools.get('compact_now').execute(args, { agent })
      emit('tools/result', { agent, name: 'compact_now' })
      return text
    },
    /** @param {{ aborted?: boolean }} [o] */
    end({ aborted = false } = {}) {
      isRunning = false
      hasAnswered = true
      record('turn/end', { turn: 1, reason: aborted ? { kind: 'aborted', reason: { kind: 'user' } } : { kind: 'completed' } })
      wake()
    },
    /** The host compacts by itself: in a turn, or between turns when a person asks. @param {number} after */
    hostCompacts(after) {
      record('compaction/start', { turn: isRunning ? 1 : null })
      world.tokens = after
      record('compaction/end')
    },
    close: () => emit('session/disposed', agent.session),
    unload: () => { for (const run of undo.splice(0)) run() },
  }
}
