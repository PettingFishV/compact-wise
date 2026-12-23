// More that the dsh and the Pi adapter must do, with core behind them and only the host stubbed.

/**
 * A scripted host with a loaded adapter and an open session, whose P is 40k: quiet is due at 110k, the floor is below 100k.
 * @typedef {object} SessionDriver
 * @property {import('../stubs/world.js').World} world
 * @property {(text: string) => unknown} type a person sends a prompt; it starts a turn when none runs
 * @property {(tokens: number) => Promise<string>} step a main request of that size; returns what the plugin added to it
 * @property {(name: string) => unknown} tool a tool call finished
 * @property {(args: object) => Promise<string>} compactNow
 * @property {(end?: { aborted?: boolean }) => unknown} end the turn
 * @property {(after: number) => unknown} hostCompacts
 * @property {() => unknown} close
 * @property {() => Promise<string>} log
 */

const HANDOFF = { node: 'parser done', next_step: 'write the printer', pending: ['open the PR'] }
const QUIET_MS = 3 * 60_000
const SETTLE_MS = 1_500

/** @param {SessionDriver} d @param {number} tokens */
async function turn(d, tokens) {
  await d.type('please go on with the parser')
  const added = await d.step(tokens)
  await d.end()
  return added
}
/** A turn that queues compact_now and goes on. @param {SessionDriver} d */
async function queue(d) {
  await d.type('please go on with the parser')
  await d.step(150_000)
  await d.compactNow(HANDOFF)
}
/** @param {SessionDriver} d */
const results = async (d) => parse(await d.log()).map((row) => row.result)
/** @param {SessionDriver} d @param {string} result */
const logged = (d, result) => d.world.until(`log row ${result}`, async () => (await results(d)).includes(result))

/**
 * For hosts whose adapter is complete.
 * @type {{ name: string, options?: { subagent?: boolean }, run: (driver: SessionDriver) => Promise<void> }[]}
 */
export const sessionScenarios = [
  {
    name: 'a quiet session is asked, compacted without a prompt, and told so later',
    async run(d) {
      await turn(d, 150_000)
      await d.world.pass(QUIET_MS)
      await logged(d, 'quiet')
      equal(d.world.asked.length, 1, 'questions')
      equal(d.world.compacted.length, 1, 'compactions')
      equal(d.world.submitted.length, 0, 'prompts')
      await d.type('and now?')
      includes(await d.step(45_000), 'compacted', 'the next request')
    },
  },
  {
    name: 'below the quiet line nothing is asked',
    async run(d) {
      await turn(d, 100_000)
      await d.world.pass(QUIET_MS)
      equal(d.world.asked.length, 0, 'questions')
    },
  },
  {
    name: 'after WAIT the next question needs 10k more',
    async run(d) {
      d.world.answers = ['WAIT: mid-debug']
      await turn(d, 150_000)
      await d.world.pass(QUIET_MS)
      await logged(d, 'judge:wait')
      await turn(d, 155_000)
      await d.world.pass(QUIET_MS)
      equal(d.world.asked.length, 1, 'questions at +5k')
      await turn(d, 161_000)
      await d.world.pass(QUIET_MS)
      await d.world.until('a second question', () => d.world.asked.length === 2)
      equal(d.world.compacted.length, 0, 'compactions')
    },
  },
  {
    name: 'compact_now compacts after the turn and the task goes on',
    async run(d) {
      await queue(d)
      equal(d.world.compacted.length, 0, 'compactions during the turn')
      await d.end()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'continued')
      equal(d.world.compacted.length, 1, 'compactions')
      await d.world.until('the continuation', () => d.world.submitted.length === 1)
      includes(d.world.submitted[0], HANDOFF.next_step, 'the continuation')
    },
  },
  {
    name: 'compact_now below the floor is refused',
    async run(d) {
      await d.type('please go on with the parser')
      await d.step(50_000)
      await d.compactNow(HANDOFF)
      await d.end()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'denied:below-floor')
      equal(d.world.compacted.length, 0, 'compactions')
    },
  },
  {
    name: 'a passing failure is tried again',
    async run(d) {
      d.world.outcomes = ['overloaded', { after: 40_000 }]
      await queue(d)
      await d.end()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'retry')
      await d.world.pass(2_000)
      await logged(d, 'done')
      equal(d.world.compacted.length, 2, 'attempts')
    },
  },
  {
    name: 'after a final failure the task still goes on',
    async run(d) {
      d.world.outcomes = ['nothing']
      await queue(d)
      await d.end()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'resumed')
      equal(d.world.compacted.length, 1, 'attempts')
      await d.world.until('the prompt', () => d.world.submitted.length === 1)
      includes(d.world.submitted[0], HANDOFF.next_step, 'the prompt')
    },
  },
  {
    name: 'a person who writes before the compaction takes over',
    async run(d) {
      await queue(d)
      await d.end()
      await turn(d, 151_000)
      await d.world.pass(SETTLE_MS)
      await logged(d, 'done')
      await d.world.pass(0)
      equal(d.world.submitted.length, 0, 'prompts')
    },
  },
  {
    name: 'a turn the person stops drops the request',
    async run(d) {
      await queue(d)
      await d.end({ aborted: true })
      await d.world.pass(SETTLE_MS)
      await logged(d, 'aborted')
      equal(d.world.compacted.length, 0, 'compactions')
      equal(d.world.submitted.length, 0, 'prompts')
    },
  },
  {
    name: 'a compaction the person stops is not repeated',
    async run(d) {
      d.world.outcomes = ['stopped']
      await queue(d)
      await d.end()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'aborted')
      await d.world.pass(2_000)
      equal(d.world.compacted.length, 1, 'attempts')
      equal(d.world.submitted.length, 0, 'prompts')
    },
  },
  {
    name: 'work after compact_now makes the request stale, and the model is told',
    async run(d) {
      await queue(d)
      for (let i = 0; i < 4; i += 1) await d.tool('read')
      includes(await d.step(152_000), 'compact_now', 'the next request')
      await d.end()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'stale')
      equal(d.world.compacted.length, 0, 'compactions')
    },
  },
  {
    name: 'a compaction of the host replaces the queued one',
    async run(d) {
      await queue(d)
      await d.hostCompacts(40_000)
      await d.end()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'continued')
      equal((await results(d)).includes('preempted'), true, 'preempted')
      equal(d.world.compacted.length, 0, 'our compactions')
    },
  },
  {
    name: 'a subagent gets neither questions nor compact_now',
    options: { subagent: true },
    async run(d) {
      await queue(d)
      await d.end()
      await d.world.pass(QUIET_MS)
      equal(d.world.asked.length, 0, 'questions')
      equal(d.world.compacted.length, 0, 'compactions')
    },
  },
  {
    name: 'a closed session drops its request',
    async run(d) {
      await queue(d)
      await d.end()
      await d.close()
      await d.world.pass(SETTLE_MS)
      await logged(d, 'closed')
      equal(d.world.compacted.length, 0, 'compactions')
    },
  },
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

/** @param {string} text @param {string} part @param {string} what */
function includes(text, part, what) {
  if (!text.includes(part)) throw new Error(`${what}: no ${JSON.stringify(part)} in ${JSON.stringify(text)}`)
}