// A host with a clock that moves only when told, files in memory, and sessions scripted by the test.
import { createController } from '../../core/controller.js'
import { resolveConfig } from '../../core/config.js'

/** @typedef {import('../../core/types.d.ts').Session} Session */
/** @typedef {import('../../core/types.d.ts').CompactResult} CompactResult */

export const MIN = 60_000
/** Below every line, between the floor and quiet, above quiet, above steer; P is 65k here. */
export const SIZE = { small: 80_000, middle: 110_000, large: 150_000, huge: 200_000 }
export const COMPACT = { text: 'COMPACT: all done\nkeep port 8431', usage: { input: 10, cacheRead: 150_000, cacheWrite: 0, output: 20 } }
export const WAIT = { text: 'WAIT: mid-debug' }
/** @type {CompactResult} */
export const PASSING = { ok: false, retry: true, aborted: false, reason: 'overloaded' }
/** @type {CompactResult} */
export const FINAL = { ok: false, retry: false, aborted: false, reason: 'nothing to compact' }

/** Lets every promise that can settle do so. */
export const settle = () => new Promise((resolve) => { setImmediate(resolve) })

/**
 * @param {{ config?: Record<string, unknown>, caps?: Partial<import('../../core/types.d.ts').Host['caps']>, files?: Record<string, string> }} [options]
 */
export function fakeHost({ config = {}, caps, files = {} } = {}) {
  let now = 0
  /** @type {{ at: number, run: () => void }[]} */
  let timers = []
  const disk = new Map(Object.entries(files))
  /** @type {import('../../core/types.d.ts').Host} */
  const host = {
    id: 'claude',
    caps: { instructions: true, exactAfter: false, learnFromHostCompaction: true, ...caps },
    dataDir: '/data',
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => { timers = timers.filter((other) => other !== timer) }
    },
    files: {
      read: async (path) => disk.get(path),
      write: async (path, text) => void disk.set(path, text),
      update: async (path, change) => void disk.set(path, change(disk.get(path))),
      append: async (path, line) => void disk.set(path, `${disk.get(path) ?? ''}${line}\n`),
    },
  }
  const controller = createController(host, resolveConfig(config))

  return {
    host,
    disk,
    timers: () => timers.length,
    /** @param {number} ms */
    async pass(ms) {
      await settle()
      const end = now + ms
      for (;;) {
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        timers = timers.filter((timer) => timer !== next)
        now = next.at
        next.run()
        await settle()
      }
      now = end
    },
    /** @returns {Record<string, any>[]} */
    log: () => (disk.get('/data/log.jsonl') ?? '').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    /** @param {string} [session] */
    results(session) {
      return this.log().filter((row) => !session || row.session === session).map((row) => row.result)
    },
    /** @param {Partial<Session>} [over] */
    open: (over) => openSession(controller, over),
  }
}

/** @param {ReturnType<typeof createController>} controller @param {Partial<Session>} [over] */
function openSession(controller, over) {
  const calls = {
    /** @type {string[]} */ asked: [],
    /** @type {AbortSignal[]} */ signals: [],
    /** @type {import('../../core/types.d.ts').CompactRequest[]} */ compacted: [],
    /** @type {string[]} */ submitted: [],
    /** @type {string[]} */ notified: [],
    /** @type {string[]} */ status: [],
  }
  const world = {
    tokens: SIZE.small,
    /** @type {{ first?: string, recent: string[] }} */
    texts: { first: 'Please build the thing for me.', recent: ['Please build the thing for me.'] },
    /** Answers and results in order; the last one repeats, an Error is thrown. @type {(Awaited<ReturnType<Session['ask']>> | Error | Promise<any>)[]} */
    answers: [COMPACT],
    /** @type {(CompactResult | Promise<CompactResult>)[]} */
    results: [{ ok: true, after: 40_000 }],
  }
  /** @template T @param {T[]} list @returns {T} */
  const next = (list) => (list.length > 1 ? /** @type {T} */ (list.shift()) : list[0])
  const usage = () => ({ tokens: world.tokens, limit: 800_000, shownOf: 1_000_000 })
  /** @type {Session} */
  const session = {
    id: 's1',
    project: '/p',
    interactive: true,
    subagent: false,
    usage: async () => usage(),
    head: () => ({ chars: 160_000, kept: 20_000 }),
    userTexts: async () => world.texts,
    lastAnswer: async () => 'LAST ANSWER',
    ask: async (question, signal) => {
      calls.asked.push(question)
      calls.signals.push(signal)
      const answer = next(world.answers)
      if (answer instanceof Error) throw answer
      return answer
    },
    compact: async (request) => {
      calls.compacted.push(request)
      const result = await next(world.results)
      if (result.ok && result.after !== undefined) world.tokens = result.after
      return result
    },
    submit: async (text) => void calls.submitted.push(text),
    status: (view) => void calls.status.push(`${view.state}: ${view.text}`),
    notify: (text, level) => void calls.notified.push(`${level}: ${text}`),
    historyHint: () => 'HISTORY HINT',
    ...over,
  }
  const control = controller.open(session)
  return {
    ...calls,
    world,
    control,
    usage,
    /** One turn of a person that leaves the context at `tokens`. @param {number} [tokens] @param {{ aborted?: boolean, during?: () => unknown }} [o] */
    async turn(tokens = world.tokens, { aborted = false, during } = {}) {
      const lines = control.personPrompt('go on')
      control.turnStart('person')
      world.tokens = tokens
      control.step(usage())
      await during?.()
      control.turnEnd({ aborted })
      await settle()
      return lines
    },
    /** A turn that ends with compact_now queued. @param {Record<string, unknown>} [args] @param {number} [tokens] */
    async queue(args, tokens = SIZE.large) {
      let answer = { ok: false, text: '' }
      await this.turn(tokens, { during: async () => { answer = await control.compactNow({ node: 'N', next_step: 'NEXT', pending: ['OPEN'], ...args }) } })
      return answer
    },
  }
}

/** A promise the test settles. @template T */
export function deferred() {
  /** @type {(value: T) => void} */
  let resolve = () => {}
  /** @type {Promise<T>} */
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}
