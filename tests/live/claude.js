/**
 * End-to-end runs of the Claude Code adapter in throwaway profiles, against the mock model: once in a
 * terminal, once the way an Orca chat runs a session.
 *
 *   npm install --no-save node-pty        once: the terminal runs need a pseudo-terminal
 *   node tests/live/claude.js [part of a name ...]    LIVE_KEEP=1 keeps the temp directories, LIVE_EVENTS=1 prints the events
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeEnv, withSandbox, writeJson } from './sandbox.js'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const EVENTS = fileURLToPath(new URL('./probe-events', import.meta.url))
const MODEL = 'claude-sonnet-5-6'
const TOOL = 'mcp__compact-wise__compact_now'
const KEY = 'test-key'
const SMALL = 40_000
/** Above the quiet line and the floor once a first request of 40k was seen. */
const LARGE = 150_000

/** @typedef {import('./mock.js').Reply} Reply */
/** @typedef {{ kind: 'question' | 'summary' | 'turn', last: string, all: string, at: number }} Call a request, by what it asks: its last message, and all of them */
/**
 * @typedef {object} World
 * @property {string} verdict
 * @property {number} [refuse] HTTP status of a summary request
 * @property {number} [slow] silence before the end of the answer that follows compact_now
 * @property {number} [slowSummary]
 */
/**
 * @typedef {object} Talk
 * @property {World} world
 * @property {string} work
 * @property {Call[]} calls
 * @property {(text: string) => Promise<void>} say types a prompt and sends it
 * @property {() => Promise<void>} stop what a person presses to stop Claude
 * @property {(what: string, test: () => unknown, ms?: number) => Promise<void>} until
 * @property {(ms: number) => Promise<void>} pause
 * @property {() => string[]} results of log.jsonl
 * @property {() => any[]} events
 * @property {(kind: Call['kind']) => Call[]} of
 */

/** What came after the last answer: the host adds hook output as a message of its own, also behind a summary request. @param {any} body */
function lastText(body) {
  const from = body.messages.findLastIndex((/** @type {any} */ m) => m.role === 'assistant') + 1
  return body.messages.slice(from).flatMap((/** @type {any} */ { content }) => (typeof content === 'string'
    ? content
    : content.map((/** @type {any} */ block) => block.text ?? JSON.stringify(block.content ?? '')))).join('\n')
}

/** @param {any} body @returns {Call['kind'] | undefined} undefined: a side request such as a title */
function kindOf(body) {
  const last = lastText(body)
  if (last.includes('exactly COMPACT or WAIT')) return 'question'
  if (/detailed summary/i.test(last)) return 'summary'
  return body.tools?.length > 0 ? 'turn' : undefined
}

/** @param {World} world @param {Call[]} calls @returns {(request: import('./mock.js').Request) => Reply} */
const model = (world, calls) => ({ body }) => {
  const kind = kindOf(body)
  const last = lastText(body)
  if (!kind) return {}
  calls.push({ kind, last, all: JSON.stringify(body.messages), at: Date.now() })
  if (kind === 'question') return { text: world.verdict, tokens: LARGE }
  if (kind === 'summary') return world.refuse ? { status: world.refuse, text: 'MOCK REFUSAL' } : { text: '<summary>MOCK SUMMARY</summary>', tokens: LARGE, stallMs: world.slowSummary }
  const isAfterTool = JSON.stringify(body.messages.findLast((/** @type {any} */ m) => m.role === 'user')).includes('tool_result')
  if (isAfterTool) return { text: 'queued', tokens: LARGE, stallMs: world.slow }
  if (last.includes('CALL')) return { tool: { name: TOOL, args: { node: 'NODE', next_step: 'NEXT STEP', pending: ['OPEN ITEM'] } }, tokens: LARGE }
  return { text: 'ok', tokens: last.includes('LARGE') ? LARGE : last.includes('MORE') ? LARGE + 11_000 : SMALL }
}

/** @type {{ name: string, options: Record<string, unknown>, settings?: object, run: (t: Talk) => Promise<void> }[]} */
const SCENARIOS = [
  {
    name: 'quiet COMPACT',
    options: { quietAfterMin: 0.05 },
    async run(t) {
      await turn(t, 'LARGE task')
      await t.until('a quiet compaction', () => t.results().includes('quiet'))
      equal(t.of('question').length, 1, 'questions')
      equal(t.of('summary').length, 1, 'summaries')
      contains(t.of('summary')[0].last, 'KEEP THIS', 'summary request')
      const turns = t.of('turn').length
      await t.pause(5_000)
      equal(t.of('turn').length, turns, 'turns started by the compaction')
      await turn(t, 'after it')
      contains(t.of('turn').at(-1)?.all, 'was compacted', 'next prompt')
    },
  },
  {
    name: 'quiet WAIT',
    options: { quietAfterMin: 0.05 },
    async run(t) {
      t.world.verdict = 'WAIT: mid-debug'
      await turn(t, 'LARGE task')
      await t.until('a WAIT', () => t.results().includes('judge:wait'))
      await turn(t, 'LARGE again')
      await t.pause(6_000)
      equal(t.of('question').length, 1, 'questions')
      await turn(t, 'MORE work')
      await t.until('a second question', () => t.of('question').length === 2)
      equal(t.of('summary').length, 0, 'summaries')
    },
  },
  {
    name: 'compact_now continues',
    options: { quietCompact: false },
    async run(t) {
      await turn(t, 'CALL it')
      await t.until('the continuation', () => t.results().includes('continued'))
      equal(t.of('summary').length, 1, 'summaries')
      contains(t.of('summary')[0].last, 'OPEN ITEM', 'summary request')
      await t.until('the next turn', () => t.of('turn').at(-1)?.all.includes('Next step: NEXT STEP'))
    },
  },
  {
    name: 'a person types into the turn that asked',
    options: { quietCompact: false },
    async run(t) {
      t.world.slow = 6_000
      await t.say('CALL it')
      await t.until('the request', () => t.results().includes('queued'))
      await t.say('TYPED IN BETWEEN')
      await t.until('the typed text', () => t.of('turn').some((c) => c.last.includes('TYPED IN BETWEEN')), 30_000)
      await t.until('a compaction', () => t.of('summary').length === 1)
      await t.pause(6_000)
      equal(t.results().includes('continued'), false, 'a continuation')
    },
  },
  {
    name: 'a person types while the request waits',
    options: { quietCompact: false },
    async run(t) {
      await turn(t, 'CALL it')
      await t.say('TYPED AFTER')
      await t.until('the typed text', () => t.of('turn').some((c) => c.last.includes('TYPED AFTER')), 30_000)
      await t.until('a compaction', () => t.of('summary').length === 1)
      await t.pause(6_000)
      equal(t.results().includes('continued'), false, 'a continuation')
    },
  },
  {
    name: 'a person types while it compacts',
    options: { quietCompact: false },
    async run(t) {
      t.world.slowSummary = 5_000
      await turn(t, 'CALL it')
      await t.until('a compaction', () => t.of('summary').length === 1)
      await t.pause(1_000)
      await t.say('TYPED MEANWHILE')
      await t.until('the typed text', () => t.of('turn').some((c) => c.last.includes('TYPED MEANWHILE')), 30_000)
      await t.pause(6_000)
      equal(t.results().includes('continued'), false, 'a continuation')
    },
  },
  {
    name: 'a failed compaction gives the task back',
    options: { quietCompact: false },
    async run(t) {
      t.world.refuse = 400
      await turn(t, 'CALL it')
      await t.until('the task going on', () => t.of('turn').at(-1)?.all.includes('compact_now did not run'), 90_000)
      await t.until('the log', () => t.results().includes('failed') && t.results().includes('resumed'))
    },
  },
  {
    name: 'a person stops the compaction',
    options: { quietCompact: false },
    async run(t) {
      t.world.slowSummary = 10_000
      await turn(t, 'CALL it')
      await t.until('a compaction', () => t.of('summary').length === 1)
      await t.pause(1_000)
      await t.stop()
      await t.until('the end of the request', () => t.results().includes('aborted'))
      await t.pause(3_000)
      equal(t.of('summary').length, 1, 'summaries')
      equal(t.results().includes('resumed'), false, 'a continuation')
    },
  },
  {
    name: '/compact-wise now',
    options: { quietCompact: false },
    async run(t) {
      await turn(t, 'LARGE task')
      await t.say('/compact-wise now')
      await t.until('a compaction', () => t.results().includes('quiet'))
      await turn(t, 'after it')
    },
  },
  {
    name: '/compact gets the instructions',
    options: { quietCompact: false },
    async run(t) {
      await turn(t, 'LARGE task')
      await t.say('/compact')
      await t.until('a compaction', () => t.results().includes('host-compact'))
      contains(t.of('summary')[0].last, 'LARGE task', 'summary request')
      await turn(t, 'after it')
    },
  },
  {
    name: 'a Stop hook that holds the turn is released',
    options: { quietCompact: false, releaseStopHooks: true },
    settings: { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'test -f hold && echo \'{"decision":"block","reason":"GO ON"}\' || true' }] }] } },
    async run(t) {
      fs.writeFileSync(path.join(t.work, 'hold'), '')
      await t.say('CALL it')
      await t.until('the continuation', () => t.results().includes('continued'))
      // The host gives up on such a hook by itself after 9 rounds.
      equal(t.of('summary').length, 1, 'summaries')
      const events = t.events()
      const held = events.slice(0, events.findIndex((e) => e.event === 'session.compact')).filter((e) => e.event === 'classic.Stop' && e.block)
      equal(held.length, 1, 'ends the hook held before the compaction')
    },
  },
]

/** One prompt and the whole turn it opens. @param {Talk} t @param {string} text */
async function turn(t, text) {
  const ends = () => t.events().filter((e) => e.event === 'turn.complete').length
  const before = ends()
  await t.say(text)
  await t.until(`the end of "${text}"`, () => ends() > before)
}

/**
 * A session in a pseudo-terminal.
 * @param {string} command @param {string} cwd @param {Record<string, string | undefined>} env
 */
async function terminal(command, cwd, env) {
  const pty = await import(/** @type {string} */ ('node-pty')).catch(() => { throw new Error('first run: npm install --no-save node-pty') })
  // As one string on Windows: an array gets its quotes escaped, which cmd does not understand.
  const [shell, args] = process.platform === 'win32' ? ['cmd.exe', `/c ${command}`] : ['/bin/sh', ['-c', command]]
  const child = pty.spawn(shell, args, { cwd, env: { ...env, TERM: 'xterm-256color' }, cols: 160, rows: 50 })
  let output = ''
  let isOver = false
  child.onData((/** @type {string} */ data) => { output += data })
  child.onExit(() => { isOver = true })
  /** @param {string} text */
  const say = async (text) => {
    child.write(text)
    // Enter in the same chunk would count as part of a paste.
    await sleep(300)
    child.write('\r')
  }
  return {
    output: () => output,
    isOver: () => isOver,
    say,
    stop: async () => { child.write('\x1b') },
    async quit() {
      await say('/exit')
      await sleep(3_000)
      if (!isOver) child.kill()
    },
  }
}

/** A headless session fed over stdin. @type {typeof terminal} */
async function headless(command, cwd, env) {
  const child = spawn(command, { cwd, env, shell: true, stdio: 'pipe', windowsHide: true })
  let output = ''
  let isOver = false
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data })
  child.on('close', () => { isOver = true })
  return {
    output: () => output,
    isOver: () => isOver,
    async say(text) {
      child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`)
    },
    async stop() {
      child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } })}\n`)
    },
    // The shell would not pass a kill on.
    quit: async () => { child.stdin.end() },
  }
}

/** @type {Record<string, { args: string, env: Record<string, string>, open: typeof terminal }>} */
const SURFACES = {
  terminal: { args: '', env: {}, open: terminal },
  orca: {
    args: '-p --input-format stream-json --output-format stream-json --verbose',
    env: { ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: 'live' },
    open: headless,
  },
}

/** @param {number} ms @returns {Promise<void>} */
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
/** @param {string} file @returns {any[]} a line being written is left out */
const jsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').flatMap((line) => {
  try {
    return [JSON.parse(line)]
  } catch {
    return []
  }
})

/** @param {string} surface @param {typeof SCENARIOS[number]} scenario */
async function check(surface, { options, settings, run }) {
  /** @type {World} */
  const world = { verdict: 'COMPACT: all done\nKEEP THIS' }
  /** @type {Call[]} */
  const calls = []
  await withSandbox(`claude-${surface}`, model(world, calls), async ({ root, home, work, base, mock }) => {
    const config = path.join(home, '.claude')
    const probe = path.join(root, 'probe')
    fs.mkdirSync(probe)
    writeJson(path.join(config, 'settings.json'), { ...settings, pluginConfigs: { 'compact-wise': { options }, 'compact-wise@inline': { options } } })
    // What the first start would ask.
    writeJson(path.join(config, '.claude.json'), {
      hasCompletedOnboarding: true, theme: 'dark', customApiKeyResponses: { approved: [KEY], rejected: [] },
      projects: { [work.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    })
    const { args, env, open } = SURFACES[surface]
    const command = `claude ${args} --model ${MODEL} --plugin-dir "${ROOT.replace(/[\\/]$/, '')}" --plugin-dir "${EVENTS}"`
    const session = await open(command, work, { ...base, ...claudeEnv(mock.url), ...env, CLAUDE_CONFIG_DIR: config, PROBE_DIR: probe.replaceAll('\\', '/') })
    const events = () => jsonl(path.join(probe, 'events.jsonl'))
    /** @type {Talk} */
    const talk = {
      world,
      work,
      calls,
      say: session.say,
      stop: session.stop,
      pause: sleep,
      events,
      of: (kind) => calls.filter((c) => c.kind === kind),
      results: () => jsonl(path.join(home, '.claude/compact-wise/log.jsonl')).map((row) => row.result),
      async until(what, test, ms = 45_000) {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
          if (await test()) return
          if (session.isOver()) break
        }
        throw new Error(`no sign of ${what}`)
      },
    }
    try {
      if (surface === 'terminal') {
        await talk.until('a prompt', () => session.output().includes('/effort'))
        await sleep(3_000)
      }
      await turn(talk, 'SMALL start')
      await run(talk)
    } catch (error) {
      console.log(`screen: ${session.output().replace(/\x1b\[[0-9;?<>=]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').slice(-2_000)}`)
      console.log(`calls: ${JSON.stringify(calls.map(({ kind, last }) => [kind, last.slice(0, 100)]))}`)
      throw error
    } finally {
      if (process.env.LIVE_EVENTS) {
        const start = events()[0]?.at
        for (const { at, event, ...rest } of events()) console.log(`  ${String(at - start).padStart(6)} ${event} ${JSON.stringify(rest)}`)
        for (const row of jsonl(path.join(home, '.claude/compact-wise/log.jsonl'))) console.log(`  ${String(Date.parse(row.ts) - start).padStart(6)} log ${JSON.stringify(row)}`)
        for (const { at, kind, last } of calls) console.log(`  ${String(at - start).padStart(6)} request ${kind} ${JSON.stringify(last.slice(0, 160))}`)
      }
      await session.quit()
      for (let i = 0; i < 100 && !session.isOver(); i += 1) await sleep(100)
    }
  })
}

/** @param {unknown} got @param {unknown} want @param {string} what */
function equal(got, want, what) {
  if (got !== want) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
}
/** @param {string | string[] | undefined} got @param {string} want @param {string} what */
function contains(got, want, what) {
  if (!got?.includes(want)) throw new Error(`${what}: ${JSON.stringify(got)?.slice(0, 300)} lacks ${JSON.stringify(want)}`)
}

const wanted = process.argv.slice(2)
for (const surface of Object.keys(SURFACES)) {
  for (const scenario of SCENARIOS) {
    const name = `${surface}: ${scenario.name}`
    if (wanted.length > 0 && !wanted.some((text) => name.includes(text))) continue
    const failure = await check(surface, scenario).then(() => undefined, (error) => error.message)
    console.log(`${failure === undefined ? 'ok  ' : 'FAIL'} ${name}${failure === undefined ? '' : `: ${failure}`}`)
    if (failure !== undefined) process.exitCode = 1
  }
}
// node-pty keeps the process alive.
process.exit()
