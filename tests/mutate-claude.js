/**
 * Breaks the Claude Code adapter, or the core under it, in one place at a time and expects a test of
 * `claude plugin test` to fail, then lists the tests that no mutation made fail. Works on a copy, one
 * run at a time, with an empty home; run it after changing hosts/claude/ or its tests (about 5 minutes):
 *
 *   node tests/mutate-claude.js [text of the mutations to run]
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'compact-wise-mutate-'))
const DIR = path.join(SCRATCH, 'plugin')
const HOME = path.join(SCRATCH, 'home')

const [register, session, files, typed] = ['register', 'session', 'files', 'typed'].map((name) => `hosts/claude/${name}.js`)
const orca = 'hosts/orca-text.js'
const controller = 'core/controller.js'

/** @type {[file: string, old: string, broken: string][]} */
const MUTATIONS = [
  // Files
  [files, ', { ifVersion })).isSet', ')) !== null'],
  [files, 'UPDATE_TRIES = 12', 'UPDATE_TRIES = 13'],
  [files, 'if (bytesOf(old) <= rotateAt)', 'if (true)'],
  [files, 'bytesOf(old) <= rotateAt', 'old.length <= rotateAt'],
  [files, 'isMoved ?', 'true ?'],
  [files, "'.1$1'", "'.2$1'"],
  [files, 'tries === RENAME_TRIES || !IN_USE.test(String(error))', 'true'],
  [files, '    try {\n      await engine().fs.write(temporary, text)\n', '    await engine().fs.write(temporary, text)\n    try {\n'],
  [files, 'await engine().fs.remove(temporary).catch(() => {})', ''],

  // What a person typed
  [typed, "HOST_TAG.test(tag) ? '' : block", 'block'],
  [typed, '(?:\\s[^<>]*)?>/gi', '>/gi'],
  [typed, "(line.trim() === '' || PASTED.test(line) ? '' : undefined)", 'undefined'],
  [typed, "(line.trim() === '' || PASTED.test(line) ? '' : undefined)", "''"],
  [orca, '/You have \\d+ orchestration messages?\\b/, ', ''],
  [typed, '/This session is being continued from a previous conversation/,', ''],
  [orca, '/^[ \\t]*\\[Agent mail\\b/, /(?:^|\\])\\u{2500}{2,} From: /u,', ''],
  [orca, '/^\\[Orca sent this automation run\\b/, ', ''],
  [orca, '/^\\[Orca: it is \\S+, the time you were asked to act\\b/, ', ''],
  [orca, '  /^<<<[ \\t]*\\n[\\s\\S]*?^>>>[ \\t]*$/gm,', ''],
  [orca, '[...UNDER_NOTE, NOTE]', '[NOTE]'],
  [typed, "/^\\/compact(?!\\S)/.test(line) || ", ''],
  [typed, '(?!\\S)/.test', '/.test'],
  [typed, '|evercontext)', ')'],
  [typed, "|| !REQUEST.test(line.replace(/^\\S+/, ''))", ''],
  [register, 'asTyped(e.text).trim()', 'e.text'],
  [session, 'if (saved) return saved', ''],
  [session, "await files.write(intentFile, first).catch(() => {})", ''],
  [session, '&& !injected.has(row.text.trim())', ''],
  [register, 'if (typed === undefined) c.claude.noteInjected(e.text)', ''],
  [register, "|| (isOrca && origin?.kind === 'sdk')", ''],
  [register, 'c.queued = [...c.queued, { text: e.text.trim(), by }].slice(-QUEUED_MAX)', ''],
  [register, "(waited < 0 ? c.opener : c.queued[waited].by) ?? 'other'", "'other'"],
  [register, 'const lines = typed === undefined ? c.control.lines() : c.control.personPrompt(typed)', 'const lines = c.control.lines()'],

  // Where a person is
  [session, 'orca ? await compactByCommand(run) : ', ''],
  [session, 'if (run.error !== undefined) throw run.error', ''],
  [register, 'own.error = error', ''],
  [session, 'if (run.result) return outcome(run, run.result, false)', ''],
  [session, 'if (is.summaries > was.summaries) return { ok: true }', ''],
  [session, 'if (is.tokens > 0 && is.tokens < was.tokens - MIN_GAIN) return { ok: true, after: is.tokens }', ''],
  [session, '{ ok: true, unconfirmed: true }', '{ ok: true }'],
  [register, 'if (c.turnId === undefined) awaitFree(c)', 'free(c)'],
  [register, 'if (current && (isIdle || current.turnId === undefined)) awaitFree(current)', ''],
  [register, 'c.freeTimer?.cancel()\n    Object.assign(c, { turnId', 'Object.assign(c, { turnId'],
  [register, 'isIdle ? TYPED_FIRST_MS : FREE_MS', 'isIdle ? TYPED_FIRST_MS : 60 * FREE_MS'],
  [register, 'isIdle ? TYPED_FIRST_MS : FREE_MS', 'isIdle ? 0 : FREE_MS'],
  [register, 'if (isIdle && isOrca) free(c)', 'if (false) free(c)'],
  [session, 'interactive: interactive || orca', 'interactive: true'],
  [session, 'interactive: interactive || orca', 'interactive'],
  [register, '(isInteractive || isOrca)', 'true'],
  [register, "if (isOff === '1') config.enabled = false", ''],
  ['core/config.js', 'enabled: flag', 'enabled: () => true'],

  // The host's own compactions
  [register, "e.trigger !== 'plugin' && !e.instructions?.trim()", "e.trigger !== 'plugin'"],
  [register, 'if (instructions) ev = { ...e, instructions }', ''],
  [register, "if (e.trigger === 'precompute') return next(ev)", ''],
  [register, 'if (r.skip === undefined) c.control.hostCompacted', 'c.control.hostCompacted'],
  [register, 'if (r.skip === undefined) c.control.hostCompacted({ before: r.tokensBefore, after: r.tokensAfter })', ''],
  [session, "aborted: run.isStopped === true, reason: result.skip", 'aborted: true, reason: result.skip'],
  [session, 'aborted: run.isStopped === true, reason }', 'aborted: false, reason }'],
  [register, "if (e.source === 'user') current?.claude.noteStop()", ''],
  [session, '!NOTHING_TO_COMPACT.test(result.skip)', 'true'],
  [session, 'retry: retry && ', 'retry: false && '],

  // Conversations and their events
  [register, 'if (current?.id === id) return current\n    current?.control.close()', 'if (current) return current'],
  [register, 'if (current?.id === id) return current\n    current?.control.close()', 'if (current?.id === id) return current'],
  [register, 'current?.control.close()\n    if (current?.isWaiting', 'if (current?.isWaiting'],
  [register, 'if (e.agentId !== undefined) return next(e)\n    const c = await reach(engineOf($))\n    if (!c) return next(e)\n    const sent', 'const c = await reach(engineOf($))\n    if (!c) return next(e)\n    const sent'],
  [register, 'e.agentId === undefined ? current : undefined', 'current'],
  [register, 'subagent: true', 'subagent: false'],
  [register, 'result.deny !== undefined || ', 'false && '],
  [register, 'c.control.toolResult(e.tool)', ''],
  [register, 'c.control.turnEnd({ aborted: e.isAborted })', 'c.control.turnEnd({ aborted: false })'],
  [register, 'c.control.turnEnd({ aborted: e.isAborted })', ''],
  [register, 'if (usage) c.control.step(usage)', ''],
  [register, "await writeLog(host, { result: 'loaded' })", ''],

  // What a person sees
  [session, 'hasStepped ? undefined : (await messages()).length', 'undefined'],
  [session, 'hasStepped ? undefined : (await messages()).length', '11'],
  [session, 'context.window, context.breakdown?.maxTokens', 'context.window'],
  [register, "if (e.args.trim().toLowerCase() !== 'now')", 'if (true)'],
  [register, 'newest.ui.toast(text)', '{}'],
  [session, '=== t.yes', '!== t.yes'],
  [session, '...(interactive && {', '...(false && {'],
  [session, "state === 'idle' ? undefined : text", 'text'],
  [session, "engine().ui.status(state === 'idle' ? undefined : text)", ''],
  [session, 'await engine().prompt.submit({ text })', '{ drop: undefined }'],
  ['core/config.js', 'language: lang', 'language: () => undefined'],

  // Stop hooks
  [register, 'options.releaseStopHooks === true', 'true'],
  [register, 'options.releaseStopHooks === true', 'false'],
  [register, 'e.agent_id !== undefined || ', ''],
  [register, '!c?.isWaiting || ', '!c || '],
  [register, ' || c.hasForceFailed) return result', ') return result'],

  // Decisions of core that a whole conversation shows
  [controller, 'config.quietAfterMin * 60_000', '60_000'],
  [controller, 'usage.tokens < s.waitedAt + REASK_GAIN', 'false'],
  [controller, 'STALE_AFTER_CALLS = 3', 'STALE_AFTER_CALLS = 9'],
  [controller, 'if (p.preempted) {', 'if (false) {'],
  [controller, 'p.interjected ?', 'false ?'],
]

const env = { ...process.env, HOME, USERPROFILE: HOME, CLAUDE_CONFIG_DIR: path.join(HOME, '.claude') }

/** Outcome by test name. @returns {Map<string, boolean>} */
function run() {
  const { stdout, stderr } = spawnSync(`claude plugin test "${DIR}"`, { encoding: 'utf8', env, timeout: 180_000, shell: true })
  return new Map([...`${stdout}\n${stderr}`.matchAll(/^\((pass|fail)\) (.*?) \[[\d.]+m?s\]\s*$/gm)].map((m) => [m[2], m[1] === 'pass']))
}

fs.mkdirSync(HOME, { recursive: true })
for (const part of ['.claude-plugin', 'hooks', 'hosts', 'core', 'tests/contract', 'tests/hosts', 'tests/stubs', 'package.json']) {
  fs.cpSync(path.join(ROOT, part), path.join(DIR, part), { recursive: true })
}

/** @type {string[]} */
const problems = []
const seen = new Set()
try {
  const clean = run()
  const already = [...clean].filter(([, isPassing]) => !isPassing).map(([name]) => name)
  if (clean.size === 0 || already.length > 0) throw new Error(`not a clean start: ${clean.size} tests, failing: ${already.join('; ')}`)

  const [, , wanted = ''] = process.argv
  const jobs = MUTATIONS.filter((mutation) => mutation.join(' ').includes(wanted))
  for (const [name, old, broken] of jobs) {
    const label = `${name}: ${JSON.stringify(old.slice(0, 80))} -> ${JSON.stringify(broken.slice(0, 50))}`
    const file = path.join(DIR, name)
    const source = fs.readFileSync(file, 'utf8')
    if (!source.includes(old)) {
      problems.push(`no such code: ${label}`)
      continue
    }
    fs.writeFileSync(file, source.replace(old, () => broken))
    const result = run()
    fs.writeFileSync(file, source)
    // A module that does not load fails every test and shows nothing.
    const failed = [...clean.keys()].filter((test) => result.get(test) === false)
    if (failed.length === 0) problems.push(`survived: ${label}`)
    else if (failed.length > clean.size * 0.9) problems.push(`broke everything: ${label}`)
    else for (const test of failed) seen.add(test)
    console.log(`${failed.length} failed: ${label}`)
  }
  const unseen = [...clean.keys()].filter((name) => !seen.has(name))
  for (const p of [...problems, ...(wanted ? [] : unseen.map((name) => `never failed: ${name}`))]) console.error(p)
  console.log(`mutate-claude: ${jobs.length} mutations, ${problems.length} not caught; ${seen.size} of ${clean.size} tests seen failing`)
  process.exitCode = problems.length + (wanted ? 0 : unseen.length) > 0 ? 1 : 0
} finally {
  fs.rmSync(SCRATCH, { recursive: true, force: true })
}
