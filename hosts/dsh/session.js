import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { typedTexts } from '../typed-text.js'

/** @typedef {import('./types.d.ts').Agent} Agent */
/** @typedef {import('./types.d.ts').Context} Context */
/** @typedef {import('./types.d.ts').Engine} Engine */
/** @typedef {import('./types.d.ts').Message} Message */
/** @typedef {import('../../core/types.d.ts').CompactResult} CompactResult */

export const NAME = 'compact-wise'

/** Defaults of @deepseek-ai/dsh-compaction-basic, for an engine that shows no config. */
const HOST_RATIO = 0.8
const HOST_HEADROOM = 65_536
/** Here the process ends with the turn. Not on ACP: the bridge answers a prompt only once the agent settles. */
const ONE_SHOT = ['headlessStartup', 'sdkAppStartup']

/** @param {unknown} content */
export const textOf = (content) =>
  Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : ''

/** Its source keeps it apart from what a person typed. @param {string} text */
export const pluginMessage = (text) => createUserMessage({
  content: [{ type: 'text', text }],
  source: { kind: NAME, form: 'snapshot', sections: [{ name: NAME, text }] },
})

/** @template T @param {() => T} run @returns {T | undefined} what an unmounted service throws reads as absent */
const maybe = (run) => {
  try {
    return run()
  } catch {
    return undefined
  }
}

/** @param {Agent} agent */
export const isSubagent = ({ session: { header } }) => header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0

/**
 * dsh mounts an engine per preset, so the agent's own comes first. Preset "minimal" has none.
 * @param {Context} ctx @param {Agent} agent @returns {Engine | undefined}
 */
export function engineOf(ctx, agent) {
  const probes = [
    () => ctx.get('agentPresets')?.serviceFor(agent, 'compaction'),
    ...[agent.ctx, ctx].flatMap((scope) => [() => scope?.get('compaction'), () => scope?.compaction]),
  ]
  for (const probe of probes) {
    const engine = maybe(probe)
    if (typeof engine?.compactNow === 'function') return engine
  }
  return undefined
}

/**
 * Where the engine compacts by itself: `resolveCompactSpec` of dsh-compaction-basic.
 * @param {Engine['config']} config
 * @param {{ provider?: string, model?: string, maxTokens?: number } | undefined} call config of the last request
 * @param {number} window
 */
export function hostLimit(config, call, window) {
  const policy = config?.modelPolicies?.find((p) => p.provider === call?.provider && p.model === call?.model)
  const byRatio = (policy?.thresholdRatio ?? config?.thresholdRatio ?? HOST_RATIO) * window
  const byRoom = window - (call?.maxTokens ?? 0) - (policy?.headroomTokens ?? config?.headroomTokens ?? HOST_HEADROOM)
  // Without room the engine has no such limit.
  return Math.floor(byRoom > 0 ? Math.min(byRatio, byRoom) : byRatio)
}

/** `<home>/sessions/<project>/<id>/session[.vN].jsonl[.zstd]`, the highest N. @param {string} home @param {string} id */
export function sessionLogFile(home, id) {
  const root = join(home, 'sessions')
  const version = (/** @type {string} */ name) => Number(/^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/.exec(name)?.[1] ?? 0)
  return maybe(() => {
    for (const project of readdirSync(root)) {
      const dir = join(root, project, id)
      if (!existsSync(dir)) continue
      const [newest] = readdirSync(dir).filter((name) => /^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(name)).sort((a, b) => version(b) - version(a))
      if (newest) return join(dir, newest)
    }
    return undefined
  })
}

/**
 * @param {Context} ctx
 * @param {Agent} agent
 * @param {string} home dsh's own directory
 * @returns {import('../../core/types.d.ts').Session & { measure(): import('../../core/types.d.ts').Usage | undefined, compacted(): void }}
 */
export function createSession(ctx, agent, home) {
  const { session } = agent
  const engine = () => engineOf(ctx, agent)
  /** The note of our running compaction. @type {Message | undefined} */
  let owed

  function measure() {
    const pressure = ctx.tokenMeter.contextPressure(session)
    const window = Number(pressure?.contextWindow)
    if (!(window > 0)) return undefined
    // The pressure is the last response's and misses a compaction; `measure` replays the log.
    const exact = Number(maybe(() => ctx.tokenMeter.measure(session)?.totalTokens))
    const call = session.requestHeader()?.config
    return {
      tokens: exact > 0 ? exact : Number(pressure?.pressureTokens),
      limit: hostLimit(engine()?.config, call, window),
      shownOf: window,
      model: call?.model,
    }
  }

  return {
    id: session.id,
    project: session.header.cwd ?? process.cwd(),
    // Without an engine nothing here can compact.
    get interactive() {
      return engine() !== undefined && !ONE_SHOT.some((service) => maybe(() => ctx.get(service)) !== undefined)
    },
    subagent: isSubagent(agent),
    measure,
    /**
     * The compaction is in the log. A message typed meanwhile starts its turn before `compactNow` settles, and takes
     * all that waits with it: the note must wait by then, and never for a compaction that failed.
     */
    compacted() {
      const note = owed
      owed = undefined
      // The log takes no entry while it tells of one. `inject` wakes nothing.
      if (note) queueMicrotask(() => agent.inject(note))
    },
    usage: async () => measure(),

    // The log is append-only: the first request outlives every compaction.
    userTexts: async () => typedTexts(
      session.snapshotEvents().filter((e) => e.type === 'user/message' && e.data?.source?.kind === 'user').map((e) => textOf(e.data.content)),
    ),
    // The engine keeps it verbatim.
    lastAnswer: async () => undefined,

    // The request the engine's summarizer makes: the last one with a message added, so the prefix is cached. Nothing enters the session.
    async ask(question, signal) {
      const header = session.requestHeader()
      if (!header?.config) return undefined
      const answer = new BlockAssembler()
      const stream = ctx.llm.stream({
        // Another effort or output cap can miss the cache.
        ...header.config,
        messages: [...session.deriveMessages(), { role: 'user', content: [{ type: 'text', text: question }] }],
        toolHistory: session.toolHistory(),
        ...(header.tools ? { tools: [...header.tools] } : {}),
        sessionId: session.id,
        purpose: `${NAME}-judge`,
        signal,
      })
      for await (const chunk of stream) answer.push(chunk)
      const { finish, usage } = answer
      if (finish.kind !== 'stop') throw new Error(finish.failure?.message ?? `the answer ended with ${finish.kind}`)
      return {
        text: textOf(answer.blocks()),
        usage: usage && {
          input: usage.inputTokens ?? 0, cacheRead: usage.cacheReadTokens ?? 0, cacheWrite: usage.cacheWriteTokens ?? 0, output: usage.outputTokens ?? 0,
        },
      }
    },

    async compact({ note, signal }) {
      /** @param {boolean} retry @param {string} reason @returns {CompactResult} */
      const failed = (retry, reason, aborted = false) => ({ ok: false, retry, aborted, reason })
      const current = engine()
      if (!current) return failed(false, 'this session has no compaction engine')
      owed = note === undefined ? undefined : pluginMessage(note)
      try {
        const done = await current.compactNow(agent, signal)
        return done ? { ok: true, after: measure()?.tokens } : failed(false, 'nothing to compact yet')
      } catch (error) {
        const { code, message } = /** @type {{ code?: string, message?: string }} */ (error)
        // The host's own code for a person's stop; our signal rethrows its reason instead.
        return failed(code !== 'cancelled', message ?? String(error), code === 'cancelled' && !signal.aborted)
      } finally {
        owed = undefined
      }
    },

    submit: async (text) => agent.followup(pluginMessage(text)),
    notify: (text, level) => ctx.logger?.[level]?.(`${NAME}: ${text}`),

    historyHint() {
      if (maybe(() => ctx.tools.get('session_event_search', agent))) return 'Text from before the compaction: search it with session_event_search.'
      const file = sessionLogFile(home, session.id)
      return file && `Text from before the compaction is in the session log: ${file.replaceAll('\\', '/')}`
    },
  }
}
