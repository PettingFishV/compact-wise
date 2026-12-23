/**
 * The plugin of this checkout in the installed hosts, against the mock model: what it does after a
 * turn, and the order in which the host really sends its events.
 *
 *   node tests/live/e2e.js [dsh-quiet pi-quiet ...]    LIVE_KEEP=1 keeps the temp directories
 *
 * Needs the host CLIs on PATH.
 */
import fs from 'node:fs'
import path from 'node:path'
import { startDsh, startPi } from './clients.js'
import { runNamed, withSandbox } from './sandbox.js'

/** @typedef {import('./mock.js').Reply} Reply */
/** @typedef {'judge' | 'summary' | 'main'} Kind */
/**
 * @typedef {object} Run
 * @property {import('./clients.js').Client['prompt']} prompt
 * @property {(result: string, count?: number) => Promise<void>} logged waits for this many such lines
 * @property {(kind: Kind, text?: string) => Promise<void>} requested waits until the model was asked for it
 * @property {() => any[]} log
 * @property {Asked[]} asked
 * @property {(what: string, ok: boolean) => void} check
 *
 * @typedef {object} Asked
 * @property {Kind} kind
 * @property {any} body
 * @property {number} at
 * @property {string} fresh what the model has not answered yet
 *
 * @typedef {object} Case
 * @property {string[]} log every result in order, without "loaded" and "p-sample"
 * @property {string[]} [hosts]
 * @property {import('./clients.js').Options} [options]
 * @property {Partial<Record<Kind, Reply>>} [replies]
 * @property {(run: Run) => Promise<void>} play
 */

// Something to summarize.
const WORK = `${'phase one work item; '.repeat(8000)} Finish phase one.`
const QUIET = { quietAfterMin: 0.02 }
const HANDOFF = { node: 'phase one -> phase two', next_step: 'RESUME-HERE SIZE-40', objective: 'finish both phases', done: ['phase one'] }

/** @param {any} content */
const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((/** @type {any} */ b) => b.text ?? '').join('\n'))

/** @param {any} body @returns {Omit<Asked, 'at'>} */
function classify(body) {
  const { messages } = body
  const fresh = messages.slice(messages.findLastIndex((/** @type {any} */ m) => m.role === 'assistant') + 1).map((/** @type {any} */ m) => textOf(m.content)).join('\n')
  const last = textOf(messages.at(-1).content)
  /** @type {Kind} */
  let kind = 'main'
  if (last.includes('The session is quiet and its context is large')) kind = 'judge'
  else if (/CONTEXT CHECKPOINT COMPACTION|Create a structured context checkpoint summary|Create a concise checkpoint of the user's request|NEW conversation messages to incorporate/.test(last)) kind = 'summary'
  return { kind, body, fresh }
}

/** @param {Asked} asked @returns {Reply} */
function mainReply({ fresh }) {
  if (fresh.includes('SECOND')) return { text: 'SECOND-OK' }
  if (fresh.includes('RESUME-HERE')) return { text: 'TASK-OK' }
  if (fresh.includes('COMPACT-NOW')) return { tool: { name: 'compact_now', args: HANDOFF } }
  return { text: 'Phase one complete.' }
}

/** @param {Asked[]} asked @param {string} text */
const sawText = (asked, text) => asked.filter((a) => a.kind === 'main' && a.fresh.includes(text)).length

/** @type {Record<string, Case>} */
const CASES = {
  // Approved: compacts without a word in the session, and the next message carries the note once.
  quiet: {
    log: ['judge:compact', 'quiet'],
    options: QUIET,
    replies: { judge: { text: 'COMPACT: phase one is closed\nNOTE-FOR-SUMMARY' } },
    async play({ prompt, logged, asked, check }) {
      await prompt(`${WORK} SIZE-40`)
      // Pi keeps the last 100 tokens and needs something before them.
      await prompt(`${'one more detail; '.repeat(50)} SIZE-110`)
      await logged('quiet')
      const [, first, judge, ...rest] = asked
      check('the judge sends the last request again, then the answer and the question', judge.kind === 'judge'
        && JSON.stringify(judge.body.messages.slice(0, first.body.messages.length)) === JSON.stringify(first.body.messages)
        && judge.body.messages.length === first.body.messages.length + 2
        && JSON.stringify(judge.body.tools) === JSON.stringify(first.body.tools))
      check('nothing but summaries follows', rest.length > 0 && rest.every((a) => a.kind === 'summary'))
      await prompt('SECOND SIZE-40')
      await prompt('SECOND again SIZE-40')
      const answers = asked.filter((a) => a.kind === 'main').slice(2)
      check('the next message says so, the one after does not', answers.map((a) => a.fresh.includes('was compacted since the last message')).join() === 'true,false')
      check('the question left no trace', !answers.some((a) => JSON.stringify(a.body).includes('The session is quiet')))
    },
  },

  // Asked once, then only after 10k more.
  wait: {
    log: ['judge:wait', 'judge:wait'],
    options: QUIET,
    replies: { judge: { text: 'WAIT: the fix is half done' } },
    async play({ prompt, logged, log, check }) {
      await prompt(`${WORK} SIZE-110`)
      await logged('judge:wait')
      await prompt('go on SIZE-115')
      await new Promise((resolve) => { setTimeout(resolve, 4000) })
      check('5k more: not asked again', log().length === 1)
      await prompt('go on SIZE-125')
      await logged('judge:wait', 2)
    },
  },

  // The tool queues, the turn ends, the compaction runs, the work resumes by itself.
  resume: {
    log: ['queued', 'done', 'continued'],
    async play({ prompt, requested, asked, check }) {
      await prompt(`${WORK} COMPACT-NOW SIZE-110`)
      await requested('main', 'RESUME-HERE')
      check('resumed once', sawText(asked, 'RESUME-HERE') === 1)
    },
  },

  // The person writes after the turn, before the compaction: they lead, nothing resumes by itself.
  person: {
    log: ['queued', 'done'],
    async play({ prompt, logged, asked, check }) {
      await prompt(`${WORK} COMPACT-NOW SIZE-110`)
      await prompt('SECOND')
      await logged('done')
      await prompt('SECOND again SIZE-40')
      await logged('p-sample')
      check('no continuation', !asked.some((a) => a.kind === 'main' && a.fresh.includes('Next step: RESUME-HERE') && !a.fresh.includes('SECOND')))
      check('both messages answered', sawText(asked, 'SECOND') === 2)
    },
  },

  // The summarizer fails for good: the work goes on in the full context.
  fail: {
    log: ['queued', 'retry', 'retry', 'retry', 'retry', 'retry', 'failed', 'resumed'],
    replies: { summary: { status: 400 } },
    async play({ prompt, logged, asked, check }) {
      await prompt(`${WORK} COMPACT-NOW SIZE-110`)
      await logged('resumed')
      await new Promise((resolve) => { setTimeout(resolve, 1000) })
      check('the model hears that nothing was compacted, once', sawText(asked, 'Nothing was compacted') === 1)
      check('the full context is still there', JSON.stringify(asked.at(-1)?.body).includes(WORK.slice(0, 1000)))
    },
  },

  // The person writes while the summary is made. Pi refuses a prompt then in RPC mode; its TUI queues it.
  typed: {
    hosts: ['dsh'],
    log: ['queued', 'done'],
    replies: { summary: { text: 'SUMMARY of phase one', stallMs: 3000 } },
    async play({ prompt, logged, requested, asked, check }) {
      await prompt(`${WORK} COMPACT-NOW SIZE-110`)
      await requested('summary')
      await prompt('SECOND SIZE-40')
      await logged('p-sample')
      check('the message is answered once, after the compaction', sawText(asked, 'SECOND') === 1 && asked.at(-1)?.kind === 'main')
      check('nothing resumes on its own', asked.filter((a) => a.kind === 'main').length === 3)
    },
  },
}
// The person writes while a summary is made that then fails: nobody may tell the model it was compacted.
CASES['typed-fail'] = {
  hosts: ['dsh'],
  // The first try was before the message, and the person leads, so nothing resumes.
  log: ['queued', 'retry', 'retry', 'retry', 'retry', 'retry', 'retry', 'failed'],
  replies: { summary: { status: 400, stallMs: 1500 } },
  async play({ prompt, logged, requested, asked, check }) {
    await prompt(`${WORK} COMPACT-NOW SIZE-110`)
    await requested('summary')
    await prompt('SECOND SIZE-110')
    await logged('failed')
    check('the model is not told of a compaction', sawText(asked, 'was compacted since') === 0)
    check('the message is answered once', sawText(asked, 'SECOND') === 1)
  },
}
CASES['typed-quiet-fail'] = {
  hosts: ['dsh'],
  log: ['judge:compact', 'quiet:failed'],
  options: QUIET,
  replies: { judge: { text: 'COMPACT: phase one is closed\nNOTE-FOR-SUMMARY' }, summary: { status: 400, stallMs: 1500 } },
  async play({ prompt, requested, asked, check }) {
    await prompt(`${WORK} SIZE-110`)
    await requested('summary')
    // Too small to be asked about again.
    await prompt('SECOND SIZE-40')
    check('the model is not told of a compaction', sawText(asked, 'was compacted since') === 0)
    check('the message is answered once', sawText(asked, 'SECOND') === 1)
  },
}
// The same in the web app, where the engine is out of the plugin's sight.
CASES['web-quiet'] = { ...CASES.quiet, hosts: ['dsh'], options: { ...QUIET, web: true } }
CASES['web-resume'] = { ...CASES.resume, hosts: ['dsh'], options: { web: true } }

/** @param {string} file @returns {any[]} */
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])

/** @param {string} name @param {typeof startDsh} startHost @param {Case} spec */
async function playCase(name, startHost, { log: expected, options = {}, replies = {}, play }) {
  /** @type {Asked[]} */
  const asked = []
  let size = 40
  return withSandbox(name, ({ body, at }) => {
    const request = { ...classify(body), at }
    asked.push(request)
    if (request.kind !== 'main') return { text: 'SUMMARY of phase one', tokens: size * 1000, ...replies[request.kind] }
    size = Number(/SIZE-(\d+)/.exec(request.fresh)?.[1] ?? size)
    return { tokens: size * 1000, ...mainReply(request) }
  }, async (box) => {
    const host = await startHost(box, options)
    const log = () => readJsonl(path.join(host.dataDir, 'log.jsonl')).filter((row) => row.result !== 'loaded')
    /** @type {string[]} */
    const problems = []
    /** @param {string} what @param {() => boolean} test */
    const until = async (what, test) => {
      for (let waited = 0; !test(); waited += 50) {
        if (waited > 60_000) throw new Error(`never came: ${what}`)
        await new Promise((resolve) => { setTimeout(resolve, 50) })
      }
    }
    try {
      await play({
        prompt: host.prompt,
        log,
        asked,
        logged: (result, count = 1) => until(result, () => log().filter((row) => row.result === result).length >= count),
        requested: (kind, text = '') => until(`${kind} ${text}`, () => asked.some((a) => a.kind === kind && a.fresh.includes(text))),
        check: (what, ok) => { if (!ok) problems.push(what) },
      })
      // Anything that comes too often shows up now.
      await new Promise((resolve) => { setTimeout(resolve, 2500) })
    } catch (error) {
      problems.push(/** @type {Error} */ (error).message)
    }
    await host.stop()
    const [samples, results] = [[], []].map((_, i) => log().map((row) => row.result).filter((result) => (result === 'p-sample') === (i === 0)))
    // Taken from the compaction itself on dsh, from the next request on Pi.
    if (samples.length !== results.filter((result) => ['done', 'quiet'].includes(result)).length) problems.push(`p-sample: ${samples.length} times`)
    if (results.join() !== expected.join()) problems.push(`log: ${results.join(' > ')}; expected ${expected.join(' > ')}`)
    const order = [
      ...readJsonl(host.record).map(({ at, event }) => ({ at, line: event })),
      ...log().map(({ ts, result, reason }) => ({ at: Date.parse(ts), line: `** ${result}${reason ? ` (${reason})` : ''}` })),
      ...asked.map(({ at, kind }) => ({ at, line: `-> model: ${kind}` })),
    ].sort((a, b) => a.at - b.at)
    console.log(`[${name}] ms since the first event`)
    for (const { at, line } of order) console.log(`${String(at - order[0].at).padStart(7)}  ${line}`)
    for (const problem of problems) console.log(`  problem: ${problem}`)
    if (problems.length > 0) console.log(host.output().slice(-3000))
    return problems.length === 0
  })
}

await runNamed(Object.fromEntries(Object.entries({ dsh: startDsh, pi: startPi }).flatMap(([id, startHost]) => Object.entries(CASES)
  .filter(([, { hosts }]) => !hosts || hosts.includes(id))
  .map(([name, spec]) => [`${id}-${name}`, () => playCase(`${id}-${name}`, startHost, spec)]))))
