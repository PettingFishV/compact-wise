import { continuationText, fenced, handoffPath, normalizeHandoff, renderHandoff } from './handoff.js'
import { handoffInstructions, quietInstructions } from './instructions.js'
import { judgeQuestion, parseVerdict } from './judge.js'
import { chatLanguage, mergeRules, resolveRules, rulesLine, textLanguage } from './language.js'
import { MIN_GAIN, addSample, baselineOf, guessP, parseProfile, pickP } from './learn.js'
import { REASK_GAIN, linesFor, steerDue } from './lines.js'
import { writeLog } from './log.js'
import { TOOL } from './schema.js'
import { strings } from './strings.js'

/** @typedef {import('./types.d.ts').Usage} Usage */
/** @typedef {import('./types.d.ts').Handoff} Handoff */
/** @typedef {import('./types.d.ts').LanguageRules} LanguageRules */
/** @typedef {import('./types.d.ts').SessionControl} SessionControl */
/** @typedef {import('./types.d.ts').CompactResult} CompactResult */

/** From the end of the turn to the queued compaction: the host settles first. */
const SETTLE_MS = 1_500
const RETRY_MS = 2_000
const MAX_RETRIES = 5
const QUIET_RETRY_MS = 30_000
const ASK_TIMEOUT_MS = 120_000
/** Far beyond any summary: a compaction that never answers must not hold the task. */
const COMPACT_TIMEOUT_MS = 10 * 60_000
/** A queued request is stale once more than this many other tool calls follow it. */
const STALE_AFTER_CALLS = 3
const RECENT_MESSAGES = 5
const LANGUAGE_TURNS = 3
const REASON_CAP = 200

/**
 * One quiet period, from its timer to the end of its compaction. It is live while it is `s.quiet`.
 * @typedef {{ stop?: () => void }} QuietRun
 */
/**
 * A queued compact_now.
 * @typedef {object} Pending
 * @property {Handoff} handoff
 * @property {string} file
 * @property {string | undefined} instructions
 * @property {number} pct
 * @property {number} calls other tool calls since
 * @property {number} retries
 * @property {boolean} personSpoke a turn of theirs follows, so nothing is submitted
 * @property {boolean} interjected they wrote during the turn that asked; it goes on, so the work still resumes
 * @property {boolean} preempted something else compacted first
 * @property {() => void} [cancel] the running timer
 */

/** @param {unknown} error */
const reasonOf = (error) => String(error instanceof Error ? error.message : error).slice(0, REASON_CAP)
/** @param {number} n */
const k = (n) => `${Math.round(n / 1_000)}k`
/** @param {number} tokens @param {Usage} usage */
const pctOf = (tokens, usage) => Math.round((tokens / usage.shownOf) * 1_000) / 10
/** @param {Usage | undefined} u @returns {u is Usage} */
const isUsable = (u) => u !== undefined && [u.tokens, u.limit, u.shownOf].every((n) => Number.isFinite(n) && n > 0)
/** An aborted question reports zeros although its input was paid for. @param {import('./types.d.ts').AskUsage | undefined} u */
const costOf = (u) => (u && Object.values(u).some((n) => n > 0) ? u : 'unknown')

/**
 * @param {import('./types.d.ts').Host} host
 * @param {import('./types.d.ts').ResolvedConfig} resolved from `resolveConfig`
 * @returns {{ open(session: import('./types.d.ts').Session): SessionControl }}
 */
export function createController(host, { config, invalid }) {
  const lang = config.language
  const t = strings(lang)
  const profileFile = `${host.dataDir}/profile.json`
  let profile = parseProfile(undefined)
  const loaded = (async () => {
    try {
      profile = parseProfile(await host.files.read(profileFile))
    } catch {
      // Unreadable now: plan without it. The next sample does not overwrite it unless `update` can read it.
    }
  })()
  let hasReportedConfig = false
  /** Rows keep their order. */
  let logged = Promise.resolve(true)

  /** @param {import('./types.d.ts').Session} session @returns {SessionControl} */
  function open(session) {
    const { id } = session
    const s = {
      isClosed: false,
      isBusy: false,
      isCompacting: false,
      /** @type {((reason: string) => void) | undefined} ends the running compaction */
      stopCompact: undefined,
      /** @type {{ before?: number, after?: number } | undefined} reported while ours ran: ours, or the host's that made ours fail */
      reported: undefined,
      /** @type {'untold' | 'told' | undefined} whether a prompt typed while ours runs heard of it; undefined: its note tells */
      meanwhile: undefined,
      /** Turns ended. */
      turns: 0,

      // Sizes
      /** @type {Usage | undefined} the last main request, until a compaction */
      last: undefined,
      isMeasured: false,
      /** @type {number | undefined} */
      baseline: undefined,
      /** @type {number | undefined} this session's latest P */
      sample: undefined,
      /** @type {{ below: number } | undefined} the next step is a sample, if it is below that */
      sampling: undefined,
      /** @type {number | undefined} */
      steeredAt: undefined,
      /** @type {{ tokens: number, pct: number } | undefined} a steer line not delivered yet */
      steer: undefined,

      // Quiet compaction
      /** A main request ran since the last compaction started. */
      hasWorked: false,
      /** @type {QuietRun | undefined} */
      quiet: undefined,
      /** @type {number | undefined} size at which another question is pointless */
      waitedAt: undefined,

      // compact_now
      /** @type {Pending | undefined} */
      pending: undefined,
      /** @type {{ note?: string } | undefined} our prompt until `whenFree`; `note`: for the person, if they come first */
      held: undefined,
      /** @type {{ handoff: Handoff, file: string } | undefined} */
      lastHandoff: undefined,

      // Lines owed to the model
      /** @type {string[]} */
      notes: [],
      owesCompactedNote: false,
      languageTurns: 0,

      // Language
      /** @type {LanguageRules} what compact_now named */
      given: { chat: '', outputs: [] },
      /** @type {import('./types.d.ts').Lang | undefined} */
      detected: undefined,
      /** @type {ReturnType<typeof resolveRules>} */
      language: { rules: { chat: '', outputs: [] }, source: 'none' },
    }

    /** @param {import('./types.d.ts').LogEntry} entry */
    const log = (entry) => {
      logged = logged.then(() => writeLog(host, { session: id, ...entry }))
    }
    /** @param {string} where @param {unknown} error */
    const logError = (where, error) => log({ result: 'error', where, reason: reasonOf(error) })
    /** Work nobody awaits. @param {string} where @param {Promise<unknown>} work */
    const background = (where, work) => void work.catch((error) => logError(where, error))
    const isActive = () => config.enabled && session.interactive && !session.subagent && !s.isClosed

    /** For what the state machine must survive. @template T @param {string} where @param {() => T} run @returns {T | undefined} */
    function attempt(where, run) {
      try {
        return run()
      } catch (error) {
        logError(where, error)
        return undefined
      }
    }

    /** @param {'idle' | 'queued' | 'compacting'} state @param {string} text */
    const show = (state, text) => session.status?.({ state, text })
    const showState = () => attempt('status', () => {
      if (!isActive()) return undefined
      if (s.isCompacting) return show('compacting', t.status.compacting)
      if (s.pending) return show('queued', t.status.queued(s.pending.handoff.node))
      if (!s.last) return show('idle', t.status.measuring)
      const { quiet } = linesOf(s.last)
      const { tokens } = s.last
      show('idle', tokens < quiet ? t.status.toQuiet(k(quiet - tokens)) : t.status.due(pctOf(tokens, s.last)))
      return undefined
    })
    /** @param {string} text @param {'info' | 'warn'} level */
    const notify = (text, level) => attempt('notify', () => session.notify?.(text, level))
    const historyHint = () => attempt('historyHint', () => session.historyHint())

    /** @param {Pending} p @param {string} text @param {'continued' | 'resumed'} result @param {string} [note] */
    async function submit(p, text, result, note) {
      const full = p.interjected ? `${text}\n\n${t.interjected}` : text
      if (session.whenFree) {
        const held = { note }
        s.held = held
        await session.whenFree().catch((error) => logError('whenFree', error))
        if (s.held !== held || s.isClosed) return
        s.held = undefined
      }
      log({ result, node: p.handoff.node })
      try {
        // Some hosts resolve only once the turn starts.
        await session.submit(full)
      } catch (error) {
        // Now only a person can restart the work: tell them, and give the model the text then.
        logError('submit', error)
        s.notes.push(full)
        notify(t.toastStopped, 'warn')
      }
    }

    // ---- sizes ----

    /** @param {Usage} usage */
    const linesOf = (usage) =>
      linesFor(pickP(profile, session.project, s.sample, guessP(session.head?.(), s.baseline)), usage, config)

    /** The host's reading, else the last main request. */
    async function readUsage() {
      await loaded
      /** @type {Usage | undefined} */
      let usage
      try {
        usage = await session.usage()
      } catch (error) {
        logError('usage', error)
      }
      return isUsable(usage) ? usage : s.last
    }

    /** @param {number} tokens */
    async function learn(tokens) {
      await loaded
      addSample(profile, session.project, tokens)
      log({ result: 'p-sample', tokens, p: profile.byProject[session.project].p })
      await host.files.update(profileFile, (old) => {
        const saved = parseProfile(old)
        addSample(saved, session.project, tokens)
        profile = saved
        return JSON.stringify(saved)
      })
    }

    /** @param {number} tokens */
    function takeSample(tokens) {
      s.sample = tokens
      background('profile', learn(tokens))
    }

    /**
     * After any compaction.
     * @param {number | undefined} after
     * @param {boolean} isSample whether its size is a P
     * @param {number} [below] unconfirmed: a next request at or above this shows that nothing was compacted
     */
    function noteCompacted(after, isSample, below = Infinity) {
      Object.assign(s, { last: undefined, steeredAt: undefined, steer: undefined, waitedAt: undefined, hasWorked: false, languageTurns: LANGUAGE_TURNS })
      s.sampling = isSample && !host.caps.exactAfter ? { below } : undefined
      if (isSample && host.caps.exactAfter && after !== undefined && after > 0) takeSample(after)
    }

    // ---- what the model needs to know ----

    /** Also settles the language rules, which depend on it. @param {LanguageRules} [given] */
    async function readTexts(given) {
      /** @type {{ first?: string, recent: string[] }} */
      let texts = { recent: [] }
      try {
        texts = await session.userTexts()
      } catch (error) {
        logError('userTexts', error)
      }
      if (given) s.given = mergeRules(s.given, given)
      const detected = chatLanguage(texts, s.detected)
      s.detected = detected ?? s.detected
      s.language = resolveRules(s.given, lang, detected)
      return { intent: texts.first, recent: texts.recent.slice(-RECENT_MESSAGES) }
    }

    async function readLastAnswer() {
      try {
        return await session.lastAnswer()
      } catch (error) {
        logError('lastAnswer', error)
        return undefined
      }
    }

    const compactedNote = (text = t.compactedNote) => [text(s.lastHandoff?.file), historyHint()].filter(Boolean).join(' ')

    // ---- one compaction ----

    /**
     * @param {Omit<import('./types.d.ts').CompactRequest, 'signal'>} request
     * @param {number | undefined} before tokens
     * @returns {Promise<CompactResult & { durationMs: number }>}
     */
    async function compact(request, before) {
      const started = host.now()
      const stopper = new AbortController()
      /** Settles at once, whatever the host does with the signal. @type {Promise<CompactResult>} */
      const stopped = new Promise((resolve) => {
        s.stopCompact = (reason) => {
          stopper.abort()
          resolve({ ok: false, retry: false, aborted: false, reason })
        }
      })
      const cancelTimeout = host.after(COMPACT_TIMEOUT_MS, () => s.stopCompact?.('no answer'))
      // A `note` says it itself, and only when the compaction worked.
      const meanwhile = request.note === undefined ? 'untold' : undefined
      Object.assign(s, { isCompacting: true, hasWorked: false, reported: undefined, meanwhile })
      showState()
      const ran = (async () => session.compact({ ...request, signal: stopper.signal }))()
        .catch((error) => /** @type {CompactResult} */ ({ ok: false, retry: true, aborted: false, reason: reasonOf(error) }))
      const result = await Promise.race([ran, stopped])
      cancelTimeout()
      Object.assign(s, { isCompacting: false, stopCompact: undefined })
      if (!result.ok) {
        if (s.reported) noteHostCompaction(s.reported)
      } else {
        s.owesCompactedNote = s.meanwhile === 'untold'
        noteCompacted(result.after, true, result.unconfirmed && before !== undefined ? before - MIN_GAIN : undefined)
      }
      return { ...result, durationMs: host.now() - started }
    }

    /** @param {{ before?: number, after?: number }} event */
    function noteHostCompaction({ before, after }) {
      cancelQuiet()
      if (s.pending) s.pending.preempted = true
      noteCompacted(after, host.caps.learnFromHostCompaction)
      log({ result: 'host-compact', before, after })
      showState()
    }

    // ---- quiet compaction ----

    /** Any activity: stop the timer and the question; a verdict on its way no longer counts. */
    function cancelQuiet() {
      const run = s.quiet
      s.quiet = undefined
      run?.stop?.()
    }

    /** @param {QuietRun} run */
    const isLive = (run) => s.quiet === run && !s.isBusy && !s.pending && !s.isCompacting && isActive()

    function armQuiet() {
      cancelQuiet()
      if (!config.quietCompact || !s.hasWorked) return
      /** @type {QuietRun} */
      const run = {}
      s.quiet = run
      run.stop = host.after(config.quietAfterMin * 60_000, () => background('quiet', runQuiet(run)))
    }

    /** @param {QuietRun} run @param {string} [approved] notes of an earlier COMPACT: a retry does not ask again */
    async function runQuiet(run, approved) {
      if (!isLive(run)) return
      const usage = await readUsage()
      if (!isLive(run) || !usage || usage.tokens < linesOf(usage).quiet) return
      if (s.waitedAt !== undefined && usage.tokens < s.waitedAt + REASK_GAIN) return
      const notes = approved ?? (await askModel(run, usage))
      if (notes === undefined) return
      const result = await compactQuietly(run, usage, 'quiet', notes)
      if (!result || result.ok || result.aborted) return
      if (!result.retry) s.waitedAt = usage.tokens
      else if (approved === undefined && isLive(run)) {
        run.stop = host.after(QUIET_RETRY_MS, () => background('quiet', runQuiet(run, notes)))
      }
    }

    /**
     * @param {QuietRun} run
     * @param {Usage} usage
     * @returns {Promise<string | undefined>} notes for the summary when the model says COMPACT and nothing happened since
     */
    async function askModel(run, usage) {
      const stopper = new AbortController()
      /** @type {string | undefined} */
      let failure
      /** Settles at once, whatever the host does with the signal. @type {Promise<undefined>} */
      const stopped = new Promise((resolve) => {
        run.stop = () => {
          stopper.abort()
          resolve(undefined)
        }
      })
      const cancelTimeout = host.after(ASK_TIMEOUT_MS, () => {
        failure = 'timeout'
        run.stop?.()
      })
      const asked = (async () => session.ask(judgeQuestion(lang, host.caps), stopper.signal))().catch((error) => {
        failure ??= reasonOf(error)
        return undefined
      })
      const answer = await Promise.race([asked, stopped])
      cancelTimeout()
      run.stop = undefined

      const verdict = answer && parseVerdict(answer.text)
      const row = { tokens: usage.tokens, pct: pctOf(usage.tokens, usage), cost: costOf(answer?.usage) }
      if (!isLive(run)) {
        log({ result: 'judge:void', ...row })
        return undefined
      }
      if (!answer) {
        log({ result: 'judge:failed', ...row, reason: failure ?? 'no answer' })
        return undefined
      }
      if (verdict?.compact) {
        log({ result: 'judge:compact', ...row, reason: verdict.reason.slice(0, REASON_CAP) })
        return verdict.notes
      }
      // At the same size another question would most likely end the same way.
      s.waitedAt = usage.tokens
      log({ result: verdict ? 'judge:wait' : 'judge:unclear', ...row, reason: (verdict?.reason ?? answer.text).slice(0, REASON_CAP) })
      return undefined
    }

    /**
     * With no prompt before or after.
     * @param {QuietRun} run
     * @param {Usage | undefined} usage
     * @param {'quiet' | 'command'} trigger
     * @param {string} notes
     * @returns {Promise<CompactResult | undefined>} undefined when something else came first
     */
    async function compactQuietly(run, usage, trigger, notes) {
      const [texts, answer] = await Promise.all([readTexts(), readLastAnswer()])
      if (!isLive(run)) return undefined
      const request = host.caps.instructions
        ? { instructions: quietInstructions({ lang, rules: s.language.rules, notes, answer, previous: s.lastHandoff?.handoff, ...texts }) }
        : { note: [compactedNote(), notes && `${t.ownNotes}\n${fenced(notes)}`].filter(Boolean).join('\n\n') }
      const result = await compact({ kind: 'quiet', ...request }, usage?.tokens)
      showState()
      const before = usage && pctOf(usage.tokens, usage)
      const row = { trigger, tokens: usage?.tokens, before, durationMs: result.durationMs }
      if (!result.ok) {
        log({ result: 'quiet:failed', ...row, reason: result.reason })
        return result
      }
      const after = usage && result.after !== undefined ? pctOf(result.after, usage) : undefined
      log({ result: 'quiet', ...row, after, unconfirmed: result.unconfirmed })
      if (trigger === 'quiet') notify(t.toastDone(before, after), 'info')
      return result
    }

    // ---- compact_now ----

    /** @param {Pending} p @param {import('./types.d.ts').LogEntry} entry */
    function dropPending(p, entry) {
      p.cancel?.()
      s.pending = undefined
      log({ node: p.handoff.node, ...entry })
      showState()
    }

    /** @param {Pending} p @param {number} ms */
    function runLater(p, ms) {
      p.cancel?.()
      p.cancel = host.after(ms, () => background('compact_now', runPending(p)))
    }

    /** @param {Pending} p */
    async function runPending(p) {
      // Busy: the end of that turn comes back here.
      if (s.pending !== p || s.isBusy || s.isCompacting || s.isClosed) return
      const { node } = p.handoff
      const usage = await readUsage()
      if (s.pending !== p || s.isBusy || s.isCompacting || s.isClosed) return
      if (p.preempted) {
        dropPending(p, { result: 'preempted' })
        return resume(p, usage?.tokens, usage)
      }
      const result = await compact({ kind: 'handoff', instructions: p.instructions, handoffFile: p.file }, usage?.tokens)
      if (s.pending !== p) return showState()
      const { durationMs } = result
      if (result.ok) {
        const after = usage && result.after !== undefined ? pctOf(result.after, usage) : undefined
        dropPending(p, { result: 'done', before: p.pct, after, durationMs, unconfirmed: result.unconfirmed })
        notify(t.toastDone(p.pct, after), 'info')
        return resume(p, result.after, usage)
      }
      const { reason } = result
      // The person stopped it: the next step is theirs.
      if (result.aborted) return dropPending(p, { result: 'aborted', reason })
      // The host's own compaction was in the way.
      if (p.preempted) return runPending(p)
      showState()
      if (result.retry && s.isBusy) return log({ result: 'retry', node, reason, waits: 'turn' })
      if (result.retry && p.retries < MAX_RETRIES) {
        p.retries += 1
        log({ result: 'retry', node, reason })
        return runLater(p, RETRY_MS)
      }
      dropPending(p, { result: 'failed', reason, durationMs })
      notify(t.toastFailed(reason), 'warn')
      if (p.personSpoke) {
        s.notes.push(t.failedNote(reason))
        return
      }
      // compact_now ended the turn, so without this the task stops halfway.
      await submit(p, t.failedResume(reason, p.handoff.next_step, p.file), 'resumed', t.failedNote(reason))
    }

    /** @param {Pending} p @param {number | undefined} after tokens @param {Usage | undefined} usage */
    async function resume(p, after, usage) {
      if (p.personSpoke) {
        if (p.preempted) s.owesCompactedNote = true
        return
      }
      s.owesCompactedNote = false
      const text = continuationText(p.handoff, {
        lang,
        before: p.pct,
        after: usage && after !== undefined ? pctOf(after, usage) : undefined,
        file: p.file,
        history: historyHint(),
        full: !host.caps.instructions,
      })
      await submit(p, text, 'continued')
    }

    function personActs() {
      if (!s.pending) return takeOver()
      if (s.isBusy) s.pending.interjected = true
      else s.pending.personSpoke = true
    }

    /** Their turn takes the place of the prompt we hold. */
    function takeOver() {
      const { held } = s
      if (!held || s.isBusy) return
      s.held = undefined
      if (held.note) s.notes.push(held.note)
      else s.owesCompactedNote = true
    }

    /** What the model is owed, oldest first. */
    function takeLines() {
      const lines = s.notes.splice(0)
      if (s.steer) {
        log({ result: 'steer', ...s.steer })
        lines.push(t.steer(s.steer.pct))
        s.steer = undefined
      }
      return lines
    }

    // ---- SessionControl ----

    /** @type {SessionControl} */
    const control = {
      turnStart(by) {
        if (by === 'person') personActs()
        s.isBusy = true
        cancelQuiet()
      },

      step(usage) {
        if (!isActive() || s.isCompacting || !isUsable(usage)) return
        const { tokens } = usage
        s.last = usage
        s.hasWorked = true
        if (!s.isMeasured) s.baseline = baselineOf(usage)
        s.isMeasured = true
        if (s.sampling && tokens < s.sampling.below) takeSample(tokens)
        s.sampling = undefined
        const { quiet, steer } = linesOf(usage)
        showState()
        // Hosts also shrink the context without a compaction.
        if (tokens < quiet) s.waitedAt = undefined
        if (tokens < steer) Object.assign(s, { steeredAt: undefined, steer: undefined })
        else if (!s.pending && steerDue(tokens, s.steeredAt, usage.limit)) {
          s.steeredAt = tokens
          s.steer = { tokens, pct: pctOf(tokens, usage) }
        }
      },

      toolResult(name) {
        const p = s.pending
        if (name === TOOL || !p || s.isCompacting) return
        p.calls += 1
        if (p.calls > STALE_AFTER_CALLS) {
          dropPending(p, { result: 'stale' })
          s.notes.push(t.stale)
        }
      },

      lines: takeLines,

      turnEnd({ aborted }) {
        s.isBusy = false
        s.turns += 1
        if (!isActive()) return
        const p = s.pending
        if (p && aborted) return dropPending(p, { result: 'aborted' })
        if (s.isCompacting) return
        if (p) runLater(p, SETTLE_MS)
        else armQuiet()
      },

      personPrompt(text) {
        if (!isActive()) return []
        cancelQuiet()
        personActs()
        const lines = takeLines()
        // Read right after the compaction that is running, whose end nobody knows yet.
        const isUnsure = s.isCompacting && s.meanwhile === 'untold'
        if (s.owesCompactedNote || (isUnsure && s.reported)) lines.push(compactedNote())
        else if (isUnsure) lines.push(compactedNote(t.compactingNote))
        s.owesCompactedNote = false
        if (isUnsure) s.meanwhile = 'told'
        // A guess stops at the first message that contradicts it.
        const typed = textLanguage(text)
        if (s.language.source === 'detected' && typed && typed !== s.detected) s.language = resolveRules(s.given, lang, undefined)
        if (s.languageTurns > 0) {
          s.languageTurns -= 1
          const line = rulesLine(s.language.rules, lang)
          if (line) lines.push(line)
        }
        return lines
      },

      async compactNow(args) {
        const turn = s.turns
        const { handoff, missing } = normalizeHandoff(args)
        const { node } = handoff
        /**
         * @param {import('./types.d.ts').LogResult} result
         * @param {string} text
         * @param {Record<string, unknown>} [extra]
         */
        const deny = (result, text, extra) => {
          log({ result, node, ...extra })
          return { ok: false, text }
        }
        /** What may have changed while this call waited. */
        const conflict = () => {
          if (!isActive()) return deny('denied:inactive', t.deny.inactive)
          if (s.isCompacting) return deny('denied:busy', t.deny.busy)
          if (turn !== s.turns) return deny('denied:interrupted', t.deny.interrupted)
          return undefined
        }
        const early = conflict()
        if (early) return early
        if (missing.length > 0) return deny('denied:missing', t.deny.missing(missing.join(', ')), { missing })
        const usage = await readUsage()
        if (!usage) return deny('denied:no-usage', t.deny.noUsage)
        const { tokens } = usage
        const pct = pctOf(tokens, usage)
        const lines = linesOf(usage)
        const isEarly = tokens < lines.floor
        if (isEarly) {
          const isRequested = /** @type {{ user_requested?: unknown }} */ (args).user_requested === true
          const size = { tokens, pct, floor: lines.floor }
          if (!isRequested) {
            return deny('denied:below-floor', t.deny.below({ used: k(tokens), pct, floor: k(lines.floor), p: k(lines.p) }), size)
          }
          let failure
          const isConfirmed = !session.confirm || (await session.confirm(t.confirm(pct, k(lines.p))).catch((error) => {
            failure = reasonOf(error)
            return false
          }))
          if (!isConfirmed) return deny('denied:declined', t.deny.declined, { ...size, reason: failure })
        }

        const { intent, recent } = await readTexts(handoff.language)
        handoff.language = s.language.rules
        const file = handoffPath(host.dataDir, host.now(), node)
        try {
          await host.files.write(file, renderHandoff(handoff, { lang, intent, recent }))
        } catch (error) {
          return deny('denied:write', t.deny.write(reasonOf(error)), { reason: reasonOf(error) })
        }
        const late = conflict()
        if (late) return late

        // The newer handoff is the truer one.
        if (s.pending) dropPending(s.pending, { result: 'replaced' })
        s.lastHandoff = { handoff, file }
        s.steer = undefined
        s.pending = {
          handoff,
          file,
          instructions: host.caps.instructions ? handoffInstructions(handoff, { lang, intent, recent, file }) : undefined,
          pct,
          calls: 0,
          retries: 0,
          personSpoke: false,
          interjected: false,
          preempted: false,
        }
        log({ result: 'queued', node, tokens, pct, file, language: s.language.source, early: isEarly || undefined })
        showState()
        return { ok: true, text: t.queued(pct, file) }
      },

      hostCompacted({ before, after, precompute }) {
        // A precompute installs nothing. While ours runs, its result tells whose this was.
        if (precompute || !isActive()) return
        if (s.isCompacting) s.reported = { before, after }
        else noteHostCompaction({ before, after })
      },

      async autoInstructions() {
        if (!config.enabled || !host.caps.instructions) return undefined
        // Mid-turn the last answer is an older turn's, or a progress line.
        const [texts, answer] = await Promise.all([readTexts(), s.isBusy ? undefined : readLastAnswer()])
        return quietInstructions({ lang, rules: s.language.rules, answer, previous: s.lastHandoff?.handoff, ...texts })
      },

      async command(arg) {
        if (!isActive()) return t.command.off
        const usage = await readUsage()
        if (arg.trim().toLowerCase() !== 'now') {
          if (!usage) return t.command.noUsage
          const { p, floor, quiet, steer } = linesOf(usage)
          return t.command.lines({
            used: k(usage.tokens), of: k(usage.shownOf), pct: pctOf(usage.tokens, usage),
            floor: k(floor), quiet: k(quiet), steer: k(steer), p: k(p), limit: k(usage.limit),
          })
        }
        cancelQuiet()
        /** @type {QuietRun} */
        const run = {}
        s.quiet = run
        const result = await compactQuietly(run, usage, 'command', '')
        if (!result) return t.command.busy
        if (!result.ok) return t.toastFailed(result.reason)
        return t.toastDone(usage && pctOf(usage.tokens, usage), usage && result.after !== undefined ? pctOf(result.after, usage) : undefined)
      },

      close() {
        cancelQuiet()
        if (s.pending) dropPending(s.pending, { result: 'closed' })
        s.isClosed = true
        s.stopCompact?.('closed')
      },
    }

    /**
     * @template {unknown[]} A
     * @template T
     * @param {string} method
     * @param {(...args: A) => T} run
     * @param {() => T} fallback
     * @returns {(...args: A) => T}
     */
    const safe = (method, run, fallback) => (...args) => {
      try {
        return run(...args)
      } catch (error) {
        logError(method, error)
        return fallback()
      }
    }
    /**
     * @template {unknown[]} A
     * @template T
     * @param {string} method
     * @param {(...args: A) => Promise<T>} run
     * @param {(reason: string) => T} fallback
     * @returns {(...args: A) => Promise<T>}
     */
    const safeAsync = (method, run, fallback) => async (...args) => {
      try {
        return await run(...args)
      } catch (error) {
        logError(method, error)
        return fallback(reasonOf(error))
      }
    }

    if (invalid.length > 0 && !hasReportedConfig && isActive()) {
      hasReportedConfig = true
      log({ result: 'config-invalid', keys: invalid })
      notify(t.invalidConfig(invalid.join(', ')), 'warn')
    }

    return {
      turnStart: safe('turnStart', control.turnStart, () => undefined),
      step: safe('step', control.step, () => undefined),
      toolResult: safe('toolResult', control.toolResult, () => undefined),
      lines: safe('lines', control.lines, () => []),
      turnEnd: safe('turnEnd', control.turnEnd, () => undefined),
      personPrompt: safe('personPrompt', control.personPrompt, () => []),
      compactNow: safeAsync('compactNow', control.compactNow, (reason) => ({ ok: false, text: t.deny.error(reason) })),
      hostCompacted: safe('hostCompacted', control.hostCompacted, () => undefined),
      autoInstructions: safeAsync('autoInstructions', control.autoInstructions, () => undefined),
      command: safeAsync('command', control.command, t.toastFailed),
      close: safe('close', control.close, () => undefined),
    }
  }

  return { open }
}
