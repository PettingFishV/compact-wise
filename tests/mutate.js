/**
 * Breaks core/ in one place at a time and expects a test to fail, then lists the core tests that no
 * mutation made fail. Works on copies; run it after changing core/ or its tests:
 *
 *   node tests/mutate.js
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), 'evercontext-mutate-'))
const PARALLEL = 4

/** @type {[file: string, old: string, broken: string][]} */
const MUTATIONS = [
  ['config', 'invalid.push(key)', 'config[key] = value'],
  ['config', '(?![a-z])/', '$/'],
  ['schema', "required: ['node', 'next_step']", "required: ['node', 'next_step', 'objective']"],
  ['schema', "items: { type: 'string' }, description", 'items: {}, description'],
  ['strings', "colon: ': ',", "colon: '',"],
  ['log', 'JSON.stringify(row)', 'JSON.stringify(entry)'],
  ['log', 'return false', 'throw new Error()'],

  ['lines', 'QUIET_GAIN = 70', 'QUIET_GAIN = 71'],
  ['lines', 'Math.sqrt(REF_RATIO / ratio)', 'REF_RATIO / ratio'],
  ['lines', 'own ?? known(model)?.ratio', 'known(model)?.ratio ?? own'],
  ['lines', '.includes(`-${id}-`)', '.includes(id)'],
  ['lines', 'CAP_FRACTION = 0.8', 'CAP_FRACTION = 1'],
  ['lines', 'known(usage.model)?.jumpAt ?? Infinity', 'Infinity'],
  ['lines', 'ownK * K', 'ownK * K * scale'],
  ['lines', 'STEER_STEP = 0.05', 'STEER_STEP = 0.06'],

  ['learn', '0.3 * dev', '0.4 * dev'],
  ['learn', '0.1 * dev', '0.2 * dev'],
  ['learn', 'est.out?.dir === dir', 'est.out'],
  ['learn', '[profile.byProject[project], profile.global]', '[profile.global, profile.byProject[project]]'],
  ['learn', 'head.chars / 4', 'head.chars / 5'],
  ['learn', 'BASELINE_MAX_MESSAGES = 3', 'BASELINE_MAX_MESSAGES = 30'],
  ['learn', 'e.p > 0', 'true'],
  ['learn', 'Object.create(null)', '{}'],

  ['language', '(han >= words || !english)', 'han >= words'],
  ['language', 'words >= 3 * han', 'words >= 30 * han'],
  ['language', ".replace(TAGGED, '\\n')", ''],
  ['language', 'KANA_HANGUL.test(prose)', 'false'],
  ['language', 'if (OTHER.test(prose))', 'if (false)'],
  ['language', '\\u{c0}-\\u{d6}\\u{d8}', '\\u{c0}'],
  ['language', ".replace(PLACEHOLDER, '')", ''],
  ['language', '(?!.*[', '(?!!!['],
  ['language', '!texts.some((text) => text.search(HAN) >= 0)', 'true'],
  ['language', 'TEXT_CAP = 20_000', 'TEXT_CAP = 30_000'],
  ['language', "zh >= en ? 'zh' : undefined", "zh >= en ? 'zh' : 'en'"],
  ['language', 'return en > 0 && ', 'return false && '],
  ['language', 'configured ?? detected', 'detected ?? configured'],
  ['language', 'given.chat || before.chat', 'given.chat'],
  ['language', ".replace(/\\s+/g, ' ')", ''],

  ['handoff', "['node', 'next_step']", "['node', 'next_step', 'objective']"],
  ['handoff', 'JSON.stringify(item)', "''"],
  ['handoff', "typeof v === 'object' && v !== null ? [v] : []", '[]'],
  ['handoff', 'chat: text(v?.chat)', 'chat: String(v?.chat)'],
  ['handoff', 'section(t.pending, bullets(h.pending))\n  section(t.done, bullets(h.done))', 'section(t.done, bullets(h.done))\n  section(t.pending, bullets(h.pending))'],
  ['handoff', 'intent && !recent.includes(intent)', 'intent'],
  ['handoff', ".replace(/^-|-$/g, '')", ''],
  ['handoff', 'part(t.pending, h.pending)', 'part(t.pending, h.pending.map((s) => s.slice(0, 400)))'],
  ['handoff', 'DECISIONS_CAP = 12', 'DECISIONS_CAP = 99'],

  ['instructions', '    t.handoffFile(file),\n', ''],
  ['instructions', 'h = { ...h, drop: [] }', 'h = { ...h, lessons: [] }'],
  ['instructions', 'previous?.pending ?? []', '(previous?.pending ?? []).slice(0, 2)'],
  ['instructions', 'MESSAGE_CAP = 1_500', 'MESSAGE_CAP = 1_600'],
  ['judge', '/\\r?\\n/', "'\\n'"],
  ['judge', 'caps.instructions ? t.notesForSummarizer : t.notesForSelf', 't.notesForSelf'],

  // The quiet path
  ['controller', 'config.quietAfterMin * 60_000', '2 * 60_000'],
  ['controller', 'usage.tokens < linesOf(usage).quiet', 'usage.tokens < 0'],
  ['controller', '!config.quietCompact || !s.hasWorked', '!s.hasWorked'],
  ['controller', '!config.quietCompact || !s.hasWorked', '!config.quietCompact'],
  ['controller', '      s.quiet = undefined\n      run?.stop?.()', '      if (run) s.quiet = undefined'],
  ['controller', '      s.quiet = undefined\n      run?.stop?.()', '      run?.stop?.()'],
  ['controller', 'usage.tokens < s.waitedAt + REASK_GAIN', 'usage.tokens < s.waitedAt'],
  ['controller', 's.waitedAt = usage.tokens\n      log', 'if (verdict) s.waitedAt = usage.tokens\n      log'],
  ['controller', "? u : 'unknown'", '? u : (u ?? 0)'],
  ['controller', 'ASK_TIMEOUT_MS = 120_000', 'ASK_TIMEOUT_MS = 180_000'],
  ['controller', 'if (!isLive(run)) {', 'if (false) {'],
  ['controller', 'QUIET_RETRY_MS = 30_000', 'QUIET_RETRY_MS = 20_000'],
  ['controller', 'else if (approved === undefined && isLive(run))', 'else'],
  ['controller', 'if (!result.retry) s.waitedAt = usage.tokens\n      else if', 'if'],
  ['controller', '|| result.aborted) return', ') return'],
  ['controller', 's.owesCompactedNote = request.note === undefined', 's.owesCompactedNote = false'],
  ['controller', 's.owesCompactedNote = request.note === undefined', 's.owesCompactedNote = true'],
  ['controller', 's.owesCompactedNote = owed && (s.owesCompactedNote || request.note !== undefined)', 's.owesCompactedNote = false'],
  ['controller', 's.owesCompactedNote = owed && (s.owesCompactedNote || request.note !== undefined)', ''],
  ['controller', 'if (tokens < quiet) s.waitedAt = undefined', ''],
  ['controller', 'notes, answer, previous: s.lastHandoff?.handoff', 'notes, answer'],
  ['controller', "logError('lastAnswer', error)\n        return undefined", 'throw error'],
  ['controller', '      s.waitedAt = usage.tokens\n      log', '      log'],

  // compact_now
  ['controller', 'SETTLE_MS = 1_500', 'SETTLE_MS = 100'],
  ['controller', 'full: !host.caps.instructions', 'full: false'],
  ['controller', 'const isEarly = tokens < lines.floor', 'const isEarly = false'],
  ['controller', 'if (missing.length > 0)', 'if (false)'],
  ['controller', 'isUsable(usage) ? usage : s.last', 'usage'],
  ['controller', 'if (!isConfirmed)', 'if (false)'],
  ['controller', 'if (isEarly) {', 'if (session.confirm) {'],
  ['controller', 'if (turn !== s.turns)', 'if (false)'],
  ['controller', "return deny('denied:write'", "deny('denied:write'"],
  ['controller', "if (s.pending) dropPending(s.pending, { result: 'replaced' })", 'if (s.pending) return { ok: false, text: t.deny.busy }'],
  ['controller', "if (s.isCompacting) return deny('denied:busy', t.deny.busy)", ''],
  ['controller', 'MAX_RETRIES = 5', 'MAX_RETRIES = 3'],
  ['controller', 'result.retry && p.retries < MAX_RETRIES', 'false'],
  ['controller', 'result.retry && p.retries < MAX_RETRIES', 'p.retries < MAX_RETRIES'],
  ['controller', "await submit(p, t.failedResume(reason, p.handoff.next_step, p.file), 'resumed', t.failedNote(reason))", ''],
  ['controller', "if (result.aborted) return dropPending(p, { result: 'aborted', reason })", ''],
  ['controller', "if (p && aborted) return dropPending(p, { result: 'aborted' })", ''],
  ['controller', '      if (p.personSpoke) {\n        if (p.preempted)', '      if (false) {\n        if (p.preempted)'],
  ['controller', '      if (p.personSpoke) {\n        s.notes', '      if (false) {\n        s.notes'],
  ['controller', "if (by === 'person') personActs()", 'personActs()'],
  ['controller', "if (by === 'person') personActs()", ''],
  ['controller', 'if (s.isBusy) s.pending.interjected = true\n      else ', ''],
  ['controller', 'p.interjected ?', 'false ?'],
  ['controller', 's.notes.push(full)\n        notify', 'notify'],
  ["controller", "notify(t.toastStopped, 'warn')", ''],
  ['controller', 'if (s.held !== held || s.isClosed) return', 'if (s.isClosed) return'],
  ['controller', 'if (s.held !== held || s.isClosed) return', 'if (s.held !== held) return'],
  ['controller', "await session.whenFree().catch((error) => logError('whenFree', error))", 'await session.whenFree()'],
  ['controller', 'if (!held || s.isBusy) return', 'if (!held) return'],
  ['controller', 'if (held.note) s.notes.push(held.note)\n      else s.owesCompactedNote = true', ''],
  ['strings', "return after === undefined ? `${from} ${before}%` : ", 'return '],
  ['controller', "attempt('historyHint', () => session.historyHint())", 'session.historyHint()'],
  ['controller', 'logError(where, error)\n        return undefined', 'throw error'],
  ['controller', 'COMPACT_TIMEOUT_MS = 10 *', 'COMPACT_TIMEOUT_MS = 11 *'],
  ['controller', 'cancelTimeout()\n      Object', 'Object'],
  ['controller', '          stopper.abort()\n          resolve({', '          resolve({'],
  ['controller', 'if (s.reported) noteHostCompaction(s.reported)', ''],
  ['controller', 'if (p.preempted) return runPending(p)', ''],
  ['controller', "if (result.retry && s.isBusy) return log({ result: 'retry', node, reason, waits: 'turn' })", ''],
  ['controller', 'STALE_AFTER_CALLS = 3', 'STALE_AFTER_CALLS = 4'],
  ['controller', 'if (p.preempted) {', 'if (false) {'],
  ['controller', 'if (precompute || !isActive())', 'if (!isActive())'],
  ['controller', 'if (s.isCompacting) s.reported = { before, after }\n        else ', ''],

  // Sizes, language, the rest
  ['controller', '{ steeredAt: undefined, steer: undefined })\n        else', '{ steer: undefined })\n        else'],
  ['controller', 'else if (!s.pending && steerDue', 'else if (steerDue'],
  ['controller', '        s.steer = undefined\n        s.pending = {', '        s.pending = {'],
  ['controller', 'steeredAt: undefined, steer: undefined, waitedAt', 'steeredAt: undefined, waitedAt'],
  ['controller', '|| !isUsable(usage)) return\n', ') return\n'],
  ['controller', 'return JSON.stringify(saved)', "return ''"],
  ['controller', 'isSample && !host.caps.exactAfter', 'isSample'],
  ['controller', 'tokens < s.sampling.below', 'true'],
  ['controller', 'noteCompacted(after, host.caps.learnFromHostCompaction)', 'noteCompacted(after, true)'],
  ['controller', 'profile = parseProfile(await host.files.read(profileFile))', ''],
  ['learn', "JSON.parse(text ?? '')\n  } catch {\n    return profile", "JSON.parse(text ?? '')\n  } catch {\n    throw new Error()"],
  ['controller', 's.sample = tokens', ''],
  ['controller', 's.baseline = baselineOf(usage)', 's.baseline = usage.tokens'],
  ['controller', 'LANGUAGE_TURNS = 3', 'LANGUAGE_TURNS = 4'],
  ['controller', 'if (given) s.given = mergeRules(s.given, given)', 'if (given) s.given = given'],
  ['controller', 'chatLanguage(texts, s.detected)', 'chatLanguage({ recent: texts.recent.slice(-5) }, s.detected)'],
  ['controller', 's.language = resolveRules(s.given, lang, undefined)', ''],
  ['controller', 'resolveRules(s.given, lang, detected)', 'resolveRules(s.given, undefined, detected)'],
  ['controller', '    const s = {\n', '    const s = shared.s ??= {\n'],
  ['controller', 'hasReportedConfig = true', ''],
  ['controller', '      cancelQuiet()\n      if (s.pending) s.pending.preempted', '      if (s.pending) s.pending.preempted'],
  ['controller', 's.isBusy ? undefined : readLastAnswer()', 'readLastAnswer()'],
  ['controller', "'command', '')", "'quiet', '')"],
  ['controller', 't.status.toQuiet(k(quiet - tokens))', 't.status.toQuiet(k(quiet))'],
  ['controller', "s.stopCompact?.('closed')", ''],
  ['controller', 'return fallback()\n', 'throw error\n'],
  ['controller', "log({ result: 'error', where, reason: reasonOf(error) })", "log({ result: 'error' })"],
]

/** @param {string} dir @returns {Promise<string[]>} names of failing tests */
const failing = (dir) => new Promise((resolve) => {
  const files = fs.readdirSync(path.join(dir, 'tests/core')).filter((f) => f.endsWith('.test.js')).map((f) => `tests/core/${f}`)
  execFile(process.execPath, ['--test', '--test-timeout=20000', '--test-reporter=tap', ...files], { cwd: dir, maxBuffer: 1e8 }, (_error, stdout) => {
    resolve([...stdout.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1]))
  })
})

/** @param {string} name */
function copy(name) {
  const dir = path.join(SCRATCH, name)
  for (const part of ['core', 'tests/core']) fs.cpSync(path.join(ROOT, part), path.join(dir, part), { recursive: true })
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'))
  return dir
}

const clean = copy('clean')
const names = fs.readdirSync(path.join(clean, 'tests/core')).filter((f) => f.endsWith('.test.js'))
  .flatMap((f) => [...fs.readFileSync(path.join(clean, 'tests/core', f), 'utf8').matchAll(/^test\('((?:[^'\\]|\\.)*)'/gm)].map((m) => m[1].replace(/\\(.)/g, '$1')))
const before = await failing(clean)
if (before.length > 0) throw new Error(`already failing: ${before.join('; ')}`)

const seen = new Set()
/** @type {string[]} */
const problems = []
const queue = [...MUTATIONS.entries()]
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const [i, [name, old, broken]] = job
    const label = `#${i} ${name}: ${JSON.stringify(old.slice(0, 70))} -> ${JSON.stringify(broken.slice(0, 50))}`
    const dir = copy(String(i))
    const file = path.join(dir, 'core', `${name}.js`)
    const source = fs.readFileSync(file, 'utf8')
    if (!source.includes(old)) {
      problems.push(`no such code: ${label}`)
      continue
    }
    const shared = broken.includes('shared.s') ? '/** @type {any} */\nconst shared = {}\n' : ''
    fs.writeFileSync(file, shared + source.replace(old, () => broken))
    const failed = await failing(dir)
    if (failed.length === 0) problems.push(`survived: ${label}`)
    for (const test of failed) seen.add(test)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}))
fs.rmSync(SCRATCH, { recursive: true, force: true })

const unseen = names.filter((name) => !seen.has(name))
for (const p of [...problems, ...unseen.map((name) => `never failed: ${name}`)]) console.error(p)
console.log(`mutate: ${MUTATIONS.length} mutations, ${problems.length} not caught; ${names.length - unseen.length} of ${names.length} core tests seen failing`)
process.exitCode = problems.length + unseen.length > 0 ? 1 : 0
