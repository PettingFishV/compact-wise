import { resolveConfig } from '../../core/config.js'
import { createController } from '../../core/controller.js'
import { writeLog } from '../../core/log.js'
import { compactTool } from '../../core/schema.js'
import { strings } from '../../core/strings.js'
import { engineOf } from './engine.js'
import { claudeFiles } from './files.js'
import { claudeSession } from './session.js'
import { asTyped, typedText } from './typed.js'

/** @typedef {'person' | 'plugin' | 'other'} Starter */

const COMMAND = 'compact-wise'
/** A command's own turn has ended by then; a compaction inside it would wait for itself. */
const COMMAND_SETTLE_MS = 1_000
/** Prompts typed into a running turn that may still open one of their own. */
const QUEUED_MAX = 10
/** A background agent keeps the session busy with nothing queued; a queued prompt comes within 0.5 s. */
const FREE_MS = 5_000
/** A terminal says idle before it takes what was typed during a compaction (measured: 70 ms before), and nothing else tells of that text. */
const TYPED_FIRST_MS = 500

/** @type {import('claude-code').Register} */
export const register = (on, options = {}) => {
  const resolved = resolveConfig(options)
  const { config } = resolved
  const t = strings(config.language)

  /** @type {ReturnType<typeof engineOf>} over the newest main-loop `$`: timers and core outlive the hook that started them */
  let newest
  const engine = () => newest
  const files = claudeFiles(engine)
  /** Set by session.start; /clear, /resume and /branch raise none. */
  let isInteractive = false
  let isOrca = false
  /** In an Orca chat never while a prompt waits in the queue. */
  let isIdle = true
  let toolName = ''
  /** @type {{ controller: ReturnType<typeof createController>, dataDir: string } | undefined} */
  let core
  /** @type {ReturnType<typeof conversation> | undefined} */
  let current

  /** @param {string} id @param {string} project @param {string} dataDir @param {ReturnType<typeof createController>} controller */
  function conversation(id, project, dataDir, controller) {
    const c = {
      id,
      /** @type {string | undefined} */
      turnId: undefined,
      /** Who sent the prompt that opens the next turn. @type {Starter | undefined} */
      opener: undefined,
      /** @type {{ text: string, by: Starter }[]} */
      queued: [],
      /** Compactions running, whoever asked. */
      compacting: 0,
      /** @type {(() => void) | undefined} */
      onFree: undefined,
      /** @type {import('claude-code').Timer | undefined} */
      freeTimer: undefined,
      // Stop hook release: a Stop we forced, and whether the turn it ended failed to compact.
      isWaiting: false,
      isForcing: false,
      wasForced: false,
      hasForceFailed: false,
    }
    const claude = claudeSession({
      engine, files, dataDir, id, project, interactive: isInteractive, orca: isOrca, lang: config.language,
      onState(state) {
        c.isWaiting = state === 'queued'
        if (state === 'idle') Object.assign(c, { wasForced: false, hasForceFailed: false })
      },
    })
    const { session } = claude
    const control = controller.open({
      ...session,
      async compact(request) {
        const result = await session.compact(request)
        if (!result.ok && c.wasForced) c.hasForceFailed = true
        return result
      },
      whenFree: () => new Promise((resolve) => {
        c.onFree = resolve
        if (c.turnId === undefined) awaitFree(c)
      }),
    })
    return Object.assign(c, { claude, session, control })
  }

  /** @typedef {{ onFree: (() => void) | undefined, freeTimer: import('claude-code').Timer | undefined }} Waiter */
  /** @param {Waiter} c */
  function free(c) {
    c.freeTimer?.cancel()
    c.onFree?.()
    Object.assign(c, { onFree: undefined, freeTimer: undefined })
  }
  /** @param {Waiter} c */
  function awaitFree(c) {
    c.freeTimer?.cancel()
    if (!c.onFree) return
    if (isIdle && isOrca) free(c)
    else c.freeTimer = newest.clock.after(isIdle ? TYPED_FIRST_MS : FREE_MS, () => free(c))
  }

  /** The open conversation, or a new one after /clear, /resume or /branch. Undefined where there is no home directory. @param {ReturnType<typeof engineOf>} from */
  async function open(from) {
    newest = from
    if (!core) return undefined
    const id = await from.session.id()
    if (current?.id === id) return current
    current?.control.close()
    const opened = conversation(id, await from.session.root(), core.dataDir, core.controller)
    current = opened
    await opened.claude.refreshTranscript().catch(() => {})
    return opened
  }
  /** Never breaks the event it is called from. @param {ReturnType<typeof engineOf>} from */
  const reach = (from) => open(from).catch(() => undefined)

  /** @param {{ kind: string } | undefined} origin */
  const isPerson = (origin) => origin?.kind === 'composer' || origin?.kind === 'bridge' || (isOrca && origin?.kind === 'sdk')

  on('session.start', async ($, e, next) => {
    newest = engineOf($)
    const [home, profile, isOff, orcaChat, orcaId] = await Promise.all([
      $.env.get('HOME'), $.env.get('USERPROFILE'), $.env.get('DISABLE_COMPACT'), $.env.get('ORCA_STRUCTURED_SESSION'), $.env.get('ORCA_AGENT_SESSION_ID'),
    ])
    const root = (home || profile)?.replace(/[\\/]$/, '')
    if (!root) return next(e)
    isInteractive = e.isInteractive
    isOrca = !e.isInteractive && orcaChat === '1' && Boolean(orcaId)
    if (isOff === '1') config.enabled = false
    const dataDir = `${root}/.claude/compact-wise`
    /** @type {import('../../core/types.d.ts').Host} */
    const host = {
      id: 'claude',
      caps: { instructions: true, exactAfter: false, learnFromHostCompaction: true },
      now: () => Date.now(),
      after(ms, run) {
        const timer = newest.clock.after(ms, run)
        return () => timer.cancel()
      },
      files,
      dataDir,
    }
    core = { controller: createController(host, resolved), dataDir }
    await writeLog(host, { result: 'loaded' })
    await reach(engineOf($))
    const tool = compactTool(config)
    // Where nobody answers, core refuses every call: the tool would only cost tokens.
    if (tool && (isInteractive || isOrca)) {
      const spec = { name: tool.name, description: tool.description, inputSchema: tool.parameters, isDeferred: false }
      toolName = (await $.tool.register(spec)).tool
      await $.command.register({ name: COMMAND, description: t.command.description, argumentHint: '[now]' })
    }
    return next(e)
  })

  on('session.end', async (_$, e, next) => {
    current?.control.close()
    if (current?.isWaiting || current?.compacting) newest.ui.status(undefined)
    current = undefined
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const c = await reach(engineOf($))
    if (!c) return next(e)
    const typed = isPerson(e.origin) ? typedText(e.command ? `/${e.command.name}` : e.text) : undefined
    /** @type {Starter} */
    const by = typed !== undefined ? 'person' : e.origin.kind === 'plugin' ? 'plugin' : 'other'
    if (e.turnId === undefined) c.opener = by
    else c.queued = [...c.queued, { text: e.text.trim(), by }].slice(-QUEUED_MAX)
    // A command's text is not a prompt.
    if (e.command) return next(e)
    if (typed === undefined) c.claude.noteInjected(e.text)
    const lines = typed === undefined ? c.control.lines() : c.control.personPrompt(typed)
    return lines.length === 0 ? next(e) : next({ ...e, context: [...(e.context ?? []), ...lines] })
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const c = await reach(engineOf($))
    if (!c) return next(e)
    const sent = asTyped(e.text).trim()
    const waited = c.queued.findIndex(({ text }) => text === sent)
    c.control.turnStart((waited < 0 ? c.opener : c.queued[waited].by) ?? 'other')
    c.queued = c.queued.slice(waited + 1)
    c.freeTimer?.cancel()
    Object.assign(c, { turnId: e.turnId, opener: undefined })
    return next(e)
  })

  on('turn.step', async function* step($, e, next) {
    const c = e.agentId === undefined ? current : undefined
    const result = yield* next(e)
    if (c && result.usage) {
      const usage = await c.claude.stepUsage(result.usage).catch(() => undefined)
      if (usage) c.control.step(usage)
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const c = await reach(engineOf($))
    if (!c) return next(e)
    c.turnId = undefined
    c.wasForced = c.isForcing
    c.isForcing = false
    if (!c.wasForced) c.hasForceFailed = false
    c.control.turnEnd({ aborted: e.isAborted })
    awaitFree(c)
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const isOwn = toolName !== '' && e.tool === toolName
    if (e.agentId !== undefined) {
      if (!isOwn || !core || !current) return next(e)
      // Core has the refusal, and logs it.
      const { text } = await core.controller.open({ ...current.session, subagent: true }).compactNow(e)
      return { deny: text }
    }
    const c = await reach(engineOf($))
    if (!c) return next(e)
    if (isOwn) {
      const { ok, text } = await c.control.compactNow(e)
      return ok ? { result: text } : { deny: text }
    }
    const result = await next(e)
    c.control.toolResult(e.tool)
    // Only plain text reliably carries a line after it.
    if (result.deny !== undefined || !(result.text || typeof result.result === 'string')) return result
    const lines = c.control.lines()
    return lines.length === 0 ? result : { ...result, context: [...(result.context ?? []), ...lines] }
  })

  on('session.state', async (_$, e, next) => {
    isIdle = e.status === 'idle'
    if (current && (isIdle || current.turnId === undefined)) awaitFree(current)
    return next(e)
  })

  // Comes before the compaction it stops fails.
  on('session.stop', async (_$, e, next) => {
    if (e.source === 'user') current?.claude.noteStop()
    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const c = await reach(engineOf($))
    if (!c) return next(e)
    /** @param {import('claude-code').SessionCompactResult} r */
    const report = (r) => {
      if (r.skip === undefined) c.control.hostCompacted({ before: r.tokensBefore, after: r.tokensAfter })
      return r
    }
    const own = c.claude.ownRun(e)
    if (own) {
      c.compacting += 1
      try {
        own.result = await next(e)
        return report(own.result)
      } catch (error) {
        own.error = error
        throw error
      } finally {
        c.compacting -= 1
      }
    }
    let ev = e
    // Text after /compact, or another plugin's, stays.
    if (e.trigger !== 'plugin' && !e.instructions?.trim()) {
      const instructions = await c.control.autoInstructions()
      if (instructions) ev = { ...e, instructions }
    }
    // Installs nothing, and runs beside a turn.
    if (e.trigger === 'precompute') return next(ev)
    const isBetweenTurns = c.turnId === undefined
    if (isBetweenTurns) c.control.turnStart('other')
    c.compacting += 1
    try {
      return report(await next(ev))
    } finally {
      c.compacting -= 1
      if (isBetweenTurns) c.control.turnEnd({ aborted: false })
    }
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const c = await reach(engineOf($))
    if (!c) return { text: t.command.off }
    if (e.args.trim().toLowerCase() !== 'now') return { text: await c.control.command(e.args) }
    $.clock.after(COMMAND_SETTLE_MS, () => {
      void c.control.command('now').then((text) => newest.ui.toast(text))
    })
    return { text: t.status.compacting }
  })

  // A blocking Stop hook, such as /goal, would keep the turn alive and the queued compaction waiting.
  if (options.releaseStopHooks === true && config.enabled) {
    on('classic.Stop', async (_$, e, next) => {
      const result = await next(e)
      const c = current
      // After a forced end that did not compact, the next end has to come by itself.
      if (e.agent_id !== undefined || result.block === undefined || !c?.isWaiting || c.hasForceFailed) return result
      c.isForcing = true
      return { ...result, preventContinuation: true, stopReason: t.stopReason }
    })
  }
}
