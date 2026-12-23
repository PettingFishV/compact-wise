// Pi as the adapter sees it. Events come in the order agent-session.js of 1.10.0 emits them.
import compactWise from '../../hosts/pi/index.js'

/** @typedef {import('../../hosts/pi/types.d.ts').Message} Message */
/** @typedef {import('../../hosts/pi/types.d.ts').Entry} Entry */
/** @typedef {import('../../hosts/pi/types.d.ts').Settings} Settings */
/** @typedef {import('../../hosts/pi/types.d.ts').Tool} Tool */
/** @typedef {import('./world.js').World} World */

const ERRORS = { nothing: 'Nothing to compact (session too small)', overloaded: 'Summarization failed: 529 overloaded', stopped: 'Compaction cancelled', timeout: 'The operation was aborted due to timeout', vetoed: 'Compaction cancelled' }

/** @param {Message['content'] | undefined} content */
const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((block) => block.text ?? '').join('\n'))

/**
 * @param {World} world
 * @param {{ settings?: Settings, mode?: 'tui' | 'rpc' | 'json' | 'print', child?: boolean, hasUI?: boolean, model?: object, activeTools?: string[] }} [o]
 */
export async function startPi(world, { settings, mode = 'tui', child = false, hasUI = true, model, activeTools } = {}) {
  /** @type {Map<string, Function[]>} */
  const listeners = new Map()
  /** @type {Map<string, Tool>} */
  const tools = new Map()
  /** @type {Map<string, any>} */
  const commands = new Map()
  /** @type {Entry[]} */
  const entries = []
  /** @type {{ request: any, options: any }[]} */
  const requests = []
  /** @type {object[]} */
  const usageRows = []
  /** @type {string[]} */
  const shown = []
  /** @type {string[]} */
  const statuses = []
  /** @type {{ role: 'user' | 'custom', text: string, customType?: string }[]} */
  let queue = []
  /** Typed during a compaction. @type {string[]} */
  let held = []
  /** @type {string[]} */
  let added = []
  /** The request whose turn has not ended. @type {{ results: Message[] } | undefined} */
  let request
  /** @type {((error: Error) => void) | undefined} */
  let stop
  let isRunning = false
  let isCompacting = false
  let isMeasured = true
  let id = 0

  const settingsNow = { ...settings, 'compact-wise': { dataDir: world.dir, ...settings?.['compact-wise'] } }
  const usedModel = { provider: 'acme', id: 'big', contextWindow: 1_000_000, cost: { input: 0, cacheRead: 0 }, ...model }

  /** Results of the handlers, in order. @param {string} event @param {object} [data] */
  async function emit(event, data = {}) {
    const results = []
    for (const run of listeners.get(event) ?? []) results.push(await run({ type: event, ...data }, ctx))
    return results.filter((result) => result !== undefined)
  }
  /** @param {Omit<Entry, 'id'>} entry */
  const append = (entry) => void entries.push({ id: `e${id += 1}`, timestamp: '2026-01-01T00:00:00.000Z', ...entry })
  /** @param {string} role @param {string} text @param {string} [customType] */
  function deliver(role, text, customType) {
    if (role === 'custom') append({ type: 'custom_message', customType, content: text })
    else append({ type: 'message', message: { role, content: [{ type: 'text', text }] } })
  }
  /** @param {'user' | 'custom'} role @param {string} text @param {string} [customType] */
  async function run(role, text, customType) {
    const notes = await emit('before_agent_start', { messageType: role, prompt: text, systemPromptOptions: { hiddenTools: pi.hiddenTools } })
    deliver(role, text, customType)
    for (const { message } of notes) {
      added.push(message.content)
      deliver('custom', message.content, message.customType)
    }
    isRunning = true
    await emit('agent_start')
  }
  /** Tools run before their turn ends. */
  async function endRequest({ stopReason = 'stop' } = {}) {
    if (!request) return
    const { results } = request
    request = undefined
    const message = { role: 'assistant', content: [{ type: 'text', text: 'on it' }], provider: usedModel.provider, model: usedModel.id, stopReason, usage: { input: world.tokens - 1_000, cacheRead: 900, cacheWrite: 100, output: 50, totalTokens: world.tokens + 50 } }
    append({ type: 'message', message })
    await emit('turn_end', { message, toolResults: results })
  }

  /** @type {any} */
  const ctx = {
    mode,
    hasUI,
    ui: {
      /** @param {string} _key @param {string} text */
      setStatus: (_key, text) => statuses.push(text),
      /** @param {string} text @param {string} level */
      notify: (text, level) => shown.push(`${level}: ${text}`),
      confirm: async (/** @type {string} */ _title, /** @type {string} */ text) => {
        shown.push(`confirm: ${text}`)
        return pi.confirms
      },
    },
    sessionManager: {
      getSessionId: () => 's1',
      getCwd: () => '/p',
      getSessionFile: () => 'C:\\sessions\\s1.jsonl',
      getBranch: () => entries,
      getEntries: () => entries,
    },
    modelRegistry: {
      /** @param {string} provider @param {string} name */
      find: (provider, name) => (provider === usedModel.provider && name === usedModel.id ? usedModel : undefined),
      /** @param {unknown} _model @param {any} request @param {any} options */
      streamSimple: (_model, request, options) => ({
        async result() {
          requests.push({ request, options })
          world.asked.push(textOf(request.messages.at(-1).content))
          return { role: 'assistant', content: [{ type: 'text', text: world.nextAnswer() }], provider: usedModel.provider, model: usedModel.id, stopReason: 'stop', usage: { input: 10, cacheRead: 900, cacheWrite: 0, output: 5, totalTokens: 915 }, ...pi.reply }
        },
      }),
    },
    model: usedModel,
    thinkingLevel: 'high',
    isIdle: () => !isRunning && !isCompacting,
    abort() {
      stop?.(new Error('Compaction cancelled'))
      if (isRunning) world.compacted.push(-1)
    },
    getContextUsage: () => ({ tokens: isMeasured ? world.tokens : null, contextWindow: usedModel.contextWindow }),
    getSystemPrompt: () => pi.prompt,
    /** @param {{ customInstructions?: string, onComplete(): void, onError(error: Error): void }} options */
    compact({ customInstructions, onComplete, onError }) {
      ctx.abort()
      // Time for the adapter to hear of messages held back meanwhile.
      compact(customInstructions).then(onComplete, onError).then(() => world.pass(100))
    },
  }

  /** @param {string} [instructions] */
  async function compact(instructions) {
    world.compacted.push(world.tokens)
    pi.instructions.push(instructions)
    isCompacting = true
    const stopper = new AbortController()
    try {
      const outcome = await Promise.race([
        world.nextOutcome(),
        new Promise((_, reject) => { stop = (error) => { stopper.abort(); reject(error) } }),
      ])
      if (outcome === 'nothing') throw new Error(ERRORS.nothing)
      const [own] = await emit('session_before_compact', { preparation: { firstKeptEntryId: 'e1', tokensBefore: world.tokens }, signal: stopper.signal })
      if (outcome === 'stopped') stopper.abort()
      if (typeof outcome === 'string') {
        await emit('session_compact_failed', { aborted: outcome === 'stopped' })
        throw new Error(ERRORS[/** @type {keyof typeof ERRORS} */ (outcome)])
      }
      await finishCompaction(outcome.after, own?.compaction)
    } finally {
      stop = undefined
      isCompacting = false
      // The TUI sends them on its own.
      setImmediate(() => { for (const text of held.splice(0)) void pi.type(text) })
    }
  }
  /** @param {number} after @param {{ summary: string }} [own] */
  async function finishCompaction(after, own) {
    const tokensBefore = world.tokens
    append({ type: 'compaction', summary: own?.summary ?? 'what Pi summarized' })
    world.tokens = after
    isMeasured = false
    await emit('session_compact', { compactionEntry: { tokensBefore } })
  }

  const pi = {
    ctx, tools, commands, entries, requests, usageRows, shown, statuses, emit,
    /** @type {(string | undefined)[]} */ instructions: [],
    /** @type {readonly string[]} */ hiddenTools: [],
    prompt: 'You are Pi.',
    /** The person's answer to a dialog. */
    confirms: true,
    /** Changes to the answer of a side question. @type {object} */
    reply: {},
    /** Pi starts no turn for a message of the adapter. */
    isDeaf: false,
    activeTools: activeTools ?? ['read', 'bash'],
    isRunning: () => isRunning,

    /** @param {string} text @param {'interactive' | 'extension'} [source] */
    async type(text, source = 'interactive') {
      if (isCompacting) return void held.push(text)
      await emit('input', { text, source })
      if (isRunning) queue.push({ role: 'user', text })
      else await run('user', text)
    },
    /** One request of the main loop; returns what the adapter added to it. @param {number} tokens */
    async step(tokens) {
      await endRequest()
      for (const { role, text, customType } of queue.splice(0)) deliver(role, text, customType)
      world.tokens = tokens
      isMeasured = true
      const messages = [{ role: 'system', content: pi.prompt, toolsAdded: [{ name: 'read' }, { name: 'bash' }], timestamp: 0 }, ...entries.flatMap(({ message, content }) => message ?? (content ? [{ role: 'custom', content }] : []))]
      await emit('context_with_system', { messages })
      request = { results: [] }
      return added.splice(0).join('\n')
    },
    /** @param {string} name @param {object} [more] @param {string} [text] */
    async tool(name, more = {}, text = 'ok') {
      /** @type {any} */
      const event = { toolName: name, content: [{ type: 'text', text }], ...more }
      const [changed] = await emit('tool_result', event)
      if (changed) added.push(textOf(changed.content.slice(1)))
      request?.results.push({ role: 'toolResult', toolName: name, ...event, ...changed })
      return changed
    },
    /** @param {object} args */
    async compactNow(args) {
      const tool = tools.get('compact_now')
      if (!tool) return ''
      const { content } = await tool.execute('c1', args, undefined, undefined, ctx)
      await pi.tool('compact_now')
      return textOf(content)
    },
    /** @param {{ aborted?: boolean, stopReason?: string }} [o] */
    async end({ aborted = false, stopReason = aborted ? 'aborted' : 'stop' } = {}) {
      await endRequest({ stopReason })
      for (const { role, text, customType } of queue.splice(0)) deliver(role, text, customType)
      isRunning = false
      await emit('agent_settled', { aborted })
    },
    /** Pi compacts by itself, in a run or between runs. @param {number} after */
    async hostCompacts(after) {
      await endRequest()
      await emit('session_before_compact', { preparation: { firstKeptEntryId: 'e1', tokensBefore: world.tokens } })
      await finishCompaction(after)
    },
    close: () => emit('session_shutdown'),
  }

  compactWise({
    on(event, run) { listeners.set(event, [...(listeners.get(event) ?? []), run]) },
    registerTool: (tool) => void tools.set(tool.name, tool),
    registerCommand: (name, command) => void commands.set(name, command),
    getActiveTools: () => pi.activeTools,
    setActiveTools(names) { pi.activeTools = names },
    getAllTools: () => [{ name: 'read', description: 'Read a file', parameters: {} }, ...tools.values()],
    getSettings: () => settingsNow,
    sendMessage({ customType, content }) {
      world.submitted.push(content)
      if (pi.isDeaf) return
      if (isRunning) queue.push({ role: 'custom', text: content, customType })
      else void run('custom', content, customType)
    },
    appendUsage: (row) => void usageRows.push(row),
  })
  const before = process.env.PI_SUBAGENT_CHILD
  process.env.PI_SUBAGENT_CHILD = child ? '1' : ''
  try {
    await emit('session_start')
  } finally {
    if (before === undefined) delete process.env.PI_SUBAGENT_CHILD
    else process.env.PI_SUBAGENT_CHILD = before
  }
  return pi
}
