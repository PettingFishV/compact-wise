// Scenarios every adapter must pass, with core behind it and only the host stubbed. Claude Code's test
// kit can import only plugin files, so the assertions are local.

/**
 * @typedef {object} Driver
 * @property {string} id host id
 * @property {(options?: Record<string, unknown>) => Promise<void>} start load the adapter and open a session
 * @property {() => Promise<string>} log content of log.jsonl
 * @property {Conversation} [talk] what drives turns; the scenarios that need them are skipped without it
 */
/**
 * @typedef {object} Conversation
 * @property {{ verdict: string, after: number, refusal?: string }} world what the model answers, the size after a
 *   compaction, and why the host refuses one
 * @property {{ questions: string[], summaries: string[], submitted: string[] }} seen private questions; what each
 *   compaction told the summarizer or, where it takes no instructions, the next turn; prompts the plugin sent
 * @property {(text: string, by?: 'person' | 'mail') => Promise<string[]>} prompt starts a turn, or joins the running one;
 *   resolves with the lines the plugin added. 'mail': the host's record says a user typed it, and only its text says otherwise
 * @property {(tokens: number) => Promise<string[]>} step a model request of that size
 * @property {(name: string) => Promise<string[]>} tool a tool call with a text result
 * @property {(args: Record<string, unknown>, from?: 'subagent') => Promise<{ ok: boolean, text: string }>} compactNow
 * @property {(aborted?: boolean) => Promise<void>} end ends the turn
 * @property {(ms: number) => Promise<void>} wait moves the clock
 * @property {() => Promise<void>} hostCompact the host compacts on its own
 * @property {() => Promise<void>} close
 */

const QUIET_MS = 3 * 60_000
/** Longer than any retry of a queued compaction. */
const QUEUE_MS = 30_000
/** P is 65k after `small`: `large` is above the quiet line, `huge` above the steer line. */
const SIZE = { small: 40_000, large: 180_000, huge: 300_000 }
const HANDOFF = { node: 'NODE', next_step: 'NEXT STEP', pending: ['OPEN ITEM'] }
const CHINESE = '\u{8bf7}\u{628a}\u{8fd9}\u{4e2a}\u{6d4b}\u{8bd5}\u{4fee}\u{597d}'

/** @type {{ name: string, run: (driver: Driver) => Promise<void> }[]} */
const starts = [
  {
    name: 'a start writes one log line through core',
    async run(d) {
      await d.start()
      const rows = parse(await d.log())
      equal(rows.length, 1, 'rows')
      equal(rows[0].host, d.id, 'host')
      equal(rows[0].result, 'loaded', 'result')
      equal(new Date(rows[0].ts).toISOString(), rows[0].ts, 'ts')
    },
  },
  {
    name: 'a second start keeps the first line',
    async run(d) {
      await d.start()
      await d.start()
      equal(parse(await d.log()).length, 2, 'rows')
    },
  },
]

/** @type {{ name: string, run: (talk: Conversation, results: () => Promise<string[]>) => Promise<void> }[]} */
const conversations = [
  {
    name: 'COMPACT compacts quietly and starts no turn',
    async run(t, results) {
      await turn(t, SIZE.large)
      await t.wait(QUIET_MS)
      equal(t.seen.questions.length, 1, 'questions')
      equal(t.seen.summaries.length, 1, 'compactions')
      contains(t.seen.summaries[0], 'KEEP THIS', 'notes')
      equal(t.seen.submitted.length, 0, 'prompts')
      contains(await results(), 'quiet', 'log')
      contains((await t.prompt('go on')).join('\n'), 'compacted', 'first prompt after it')
    },
  },
  {
    name: 'WAIT keeps the context, and the question returns after 10k more',
    async run(t, results) {
      t.world.verdict = 'WAIT: mid-debug'
      await turn(t, SIZE.large)
      await t.wait(QUIET_MS)
      await turn(t, SIZE.large + 5_000)
      await t.wait(QUIET_MS)
      equal(t.seen.questions.length, 1, 'questions')
      await turn(t, SIZE.large + 11_000)
      await t.wait(QUIET_MS)
      equal(t.seen.questions.length, 2, 'questions')
      equal(t.seen.summaries.length, 0, 'compactions')
      contains(await results(), 'judge:wait', 'log')
    },
  },
  {
    name: 'a prompt during the quiet minutes starts them over',
    async run(t) {
      await turn(t, SIZE.large)
      await t.wait(QUIET_MS - 1_000)
      await turn(t, SIZE.large)
      await t.wait(QUIET_MS - 1_000)
      equal(t.seen.questions.length, 0, 'questions')
    },
  },
  {
    name: 'compact_now compacts after the turn and continues the task',
    async run(t, results) {
      const { ok } = await queue(t)
      equal(ok, true, 'queued')
      equal(t.seen.summaries.length, 0, 'compactions during the turn')
      await t.end()
      await t.wait(QUEUE_MS)
      equal(t.seen.summaries.length, 1, 'compactions')
      equal(t.seen.submitted.length, 1, 'prompts')
      contains(t.seen.submitted[0], 'NEXT STEP', 'continuation')
      contains(t.seen.submitted[0], 'OPEN ITEM', 'continuation')
      contains(await results(), 'continued', 'log')
    },
  },
  {
    name: 'a compaction that keeps failing gives the task back',
    async run(t, results) {
      t.world.refusal = 'overloaded'
      await queue(t)
      await t.end()
      await t.wait(QUEUE_MS)
      equal(t.seen.submitted.length, 1, 'prompts')
      contains(t.seen.submitted[0], 'overloaded', 'reason')
      contains(t.seen.submitted[0], 'NEXT STEP', 'next step')
      contains(await results(), 'failed', 'log')
    },
  },
  {
    name: 'a person who writes after the turn takes over: no continuation',
    async run(t, results) {
      await queue(t)
      await t.end()
      await turn(t, SIZE.large)
      await t.wait(QUEUE_MS)
      equal(t.seen.summaries.length, 1, 'compactions')
      equal(t.seen.submitted.length, 0, 'prompts')
      contains(await results(), 'done', 'log')
    },
  },
  {
    name: 'a person who writes into the turn that asked does not stop the task',
    async run(t) {
      await queue(t)
      await t.prompt('and mind the tests')
      await t.end()
      await t.wait(QUEUE_MS)
      equal(t.seen.submitted.length, 1, 'prompts')
      contains(t.seen.submitted[0], 'follow the user', 'continuation')
    },
  },
  {
    name: 'a stopped turn drops the request',
    async run(t, results) {
      await queue(t)
      await t.end(true)
      await t.wait(QUEUE_MS)
      equal(t.seen.summaries.length, 0, 'compactions')
      equal(t.seen.submitted.length, 0, 'prompts')
      contains(await results(), 'aborted', 'log')
    },
  },
  {
    name: 'a fourth tool call makes the request stale, and the model is told once',
    async run(t, results) {
      await queue(t)
      const lines = []
      for (let i = 0; i < 5; i += 1) lines.push(...await t.tool('Bash'), ...await t.step(SIZE.large))
      equal(lines.length, 1, 'lines')
      contains(lines[0], 'expired', 'line')
      await t.end()
      await t.wait(QUEUE_MS)
      equal(t.seen.summaries.length, 0, 'compactions')
      contains(await results(), 'stale', 'log')
    },
  },
  {
    name: 'a large context reminds the model once',
    async run(t, results) {
      await t.prompt('go on')
      const lines = []
      for (let i = 0; i < 3; i += 1) lines.push(...await t.step(SIZE.huge), ...await t.tool('Bash'))
      await t.end()
      equal(lines.length, 1, 'lines')
      contains(lines[0], 'compact_now', 'line')
      contains(await results(), 'steer', 'log')
    },
  },
  {
    name: 'a subagent cannot compact',
    async run(t, results) {
      await t.prompt('go on')
      await t.step(SIZE.large)
      const { ok } = await t.compactNow(HANDOFF, 'subagent')
      await t.end()
      await t.wait(QUEUE_MS)
      equal(ok, false, 'queued')
      equal(t.seen.summaries.length, 0, 'compactions')
      contains(await results(), 'denied:inactive', 'log')
    },
  },
  {
    name: 'a closed session runs nothing',
    async run(t, results) {
      await queue(t)
      await t.end()
      await t.close()
      await t.wait(QUIET_MS)
      equal(t.seen.summaries.length, 0, 'compactions')
      equal(t.seen.submitted.length, 0, 'prompts')
      contains(await results(), 'closed', 'log')
    },
  },
  {
    name: 'when the host compacts first, the request only continues the task',
    async run(t, results) {
      await queue(t)
      await t.end()
      await t.hostCompact()
      await t.wait(QUEUE_MS)
      equal(t.seen.summaries.length, 0, 'own compactions')
      equal(t.seen.submitted.length, 1, 'prompts')
      contains(await results(), 'preempted', 'log')
    },
  },
  {
    name: 'mail that looks typed does not change the chat language',
    async run(t) {
      await turn(t, SIZE.small, CHINESE)
      for (let i = 0; i < 6; i += 1) {
        await t.prompt(`You have ${i + 1} orchestration messages. Run \`orca orchestration check\` and read all of them now.`, 'mail')
        await t.step(SIZE.large)
        await t.end()
      }
      await t.wait(QUIET_MS)
      equal(t.seen.summaries.length, 1, 'compactions')
      contains(`${t.seen.summaries[0]}\n${(await t.prompt('ok')).join('\n')}`, 'Chinese', 'language')
    },
  },
]

/** One turn of a person. @param {Conversation} t @param {number} tokens @param {string} [text] */
async function turn(t, tokens, text = 'go on') {
  await t.prompt(text)
  await t.step(tokens)
  await t.end()
}

/** A running turn with compact_now queued. @param {Conversation} t */
async function queue(t) {
  await t.prompt('go on')
  await t.step(SIZE.large)
  return t.compactNow(HANDOFF)
}

/** @type {{ name: string, needsTalk: boolean, run: (driver: Driver) => Promise<void> }[]} */
export const scenarios = [
  ...starts.map((s) => ({ ...s, needsTalk: false })),
  ...conversations.map(({ name, run }) => ({
    name,
    needsTalk: true,
    /** @param {Driver} d */
    async run(d) {
      if (!d.talk) throw new Error('the driver has no talk')
      d.talk.world.verdict = 'COMPACT: all done\nKEEP THIS'
      await d.start()
      await turn(d.talk, SIZE.small)
      await run(d.talk, async () => parse(await d.log()).map((row) => row.result))
    },
  })),
]

/** @param {string} text */
const parse = (text) => text.split('\n').filter(Boolean).map((line) => JSON.parse(line))

/**
 * @param {unknown} got
 * @param {unknown} want
 * @param {string} what
 */
function equal(got, want, what) {
  if (got !== want) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
}

/** @param {string | string[]} got @param {string} want @param {string} what */
function contains(got, want, what) {
  if (!got?.includes(want)) throw new Error(`${what}: ${JSON.stringify(got)} lacks ${JSON.stringify(want)}`)
}
