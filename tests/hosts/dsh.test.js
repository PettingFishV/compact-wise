import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { engineOf, hostLimit, sessionLogFile } from '../../hosts/dsh/session.js'
import { startDsh, typed } from '../stubs/dsh-host.js'
import { createUserMessage } from '../stubs/dsh-llm.js'
import { WAIT, createWorld } from '../stubs/world.js'

const HANDOFF = { node: 'parser done', next_step: 'write the printer', pending: ['open the PR'] }
const QUIET_MS = 3 * 60_000
const MAIL = '[Agent mail. Not typed by the user.]\nFrom: worker\n\ndone'

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startDsh>[1]} [o] */
async function open(t, o) {
  const world = await createWorld(t)
  await world.put('profile.json', JSON.stringify({ byProject: { '/p': { p: 40_000, n: 3 } } }))
  const dsh = startDsh(world, o)
  const rows = async () => (await world.read('log.jsonl')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return {
    world,
    dsh,
    rows,
    /** @param {string} result */
    logged: (result) => world.until(result, async () => (await rows()).some((row) => row.result === result)),
    /** @param {number} tokens */
    async turn(tokens) {
      dsh.type('please go on')
      await dsh.step(tokens)
      dsh.end()
    },
    async queue() {
      dsh.type('please go on')
      await dsh.step(150_000)
      const text = await dsh.compactNow(HANDOFF)
      dsh.end()
      return text
    },
  }
}

test('without dataDir the log goes under DSH_HOME', async (t) => {
  const world = await createWorld(t)
  const old = process.env.DSH_HOME
  t.after(() => { if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old })
  process.env.DSH_HOME = world.dir
  startDsh(world, { options: { dataDir: undefined } })
  await world.until('the row', () => world.read('compact-wise/log.jsonl'))
  assert.equal(JSON.parse(await world.read('compact-wise/log.jsonl')).host, 'dsh')
})

test('a dataDir that is not text is reported and does not stop the plugin from loading', async (t) => {
  const old = process.env.DSH_HOME
  t.after(() => { if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old })
  const world = await createWorld(t)
  process.env.DSH_HOME = world.dir
  const dsh = startDsh(world, { options: { dataDir: 5 } })
  dsh.type('please go on')
  await dsh.step(150_000)
  dsh.end()
  await world.until('the row', async () => (await world.read('compact-wise/log.jsonl')).includes('"keys":["dataDir"]'))
})

test('dataDir is not reported as an unknown setting', async (t) => {
  const { turn, rows, logged, world } = await open(t, { options: { quietAfterMin: 'soon' } })
  await turn(150_000)
  await logged('config-invalid')
  await world.pass(0)
  assert.deepEqual((await rows()).find((row) => row.result === 'config-invalid').keys, ['quietAfterMin'])
})

test('the host limit follows the engine: ratio, room, model policy', () => {
  assert.equal(hostLimit(undefined, { maxTokens: 8_000 }, 1_000_000), 800_000)
  assert.equal(hostLimit(undefined, { maxTokens: 8_000 }, 200_000), 200_000 - 8_000 - 65_536)
  assert.equal(hostLimit(undefined, undefined, 64_000), 51_200)
  assert.equal(hostLimit({ thresholdRatio: 0.5, headroomTokens: 1_000 }, undefined, 100_000), 50_000)
  const modelPolicies = [{ provider: 'a', model: 'm', thresholdRatio: 0.3 }]
  assert.equal(hostLimit({ modelPolicies }, { provider: 'a', model: 'm' }, 1_000_000), 300_000)
  assert.equal(hostLimit({ modelPolicies }, { provider: 'b', model: 'm' }, 1_000_000), 800_000)
})

test('the engine of the agent\'s preset comes before the global one', () => {
  const [preset, own, global] = [1, 2, 3].map((id) => ({ id, compactNow: async () => null }))
  const agent = /** @type {any} */ ({ ctx: { get: () => own } })
  /** @param {Record<string, unknown>} services */
  const ctx = (services) => /** @type {any} */ ({ get: (/** @type {string} */ name) => services[name] })
  assert.equal(engineOf(ctx({ agentPresets: { serviceFor: () => preset }, compaction: global }), agent), preset)
  assert.equal(engineOf(ctx({ compaction: global }), agent), own)
  assert.equal(engineOf(ctx({ compaction: global }), /** @type {any} */ ({})), global)
  assert.equal(engineOf(/** @type {any} */ ({ get() { throw new Error('unmounted') } }), /** @type {any} */ ({})), undefined)
})

test('the newest version of the session log is named', async (t) => {
  const world = await createWorld(t)
  for (const name of ['session.jsonl', 'session.v2.jsonl', 'session.v10.jsonl.zstd', 'notes.jsonl']) await world.put(`sessions/proj/s1/${name}`, '')
  assert.equal(sessionLogFile(world.dir, 's1'), join(world.dir, 'sessions', 'proj', 's1', 'session.v10.jsonl.zstd'))
  assert.equal(sessionLogFile(world.dir, 's2'), undefined)
  assert.equal(sessionLogFile(join(world.dir, 'none'), 's1'), undefined)
})

test('in a subagent, without an engine, or where the process ends with the turn, compact_now is refused', async (t) => {
  for (const o of [{ header: { origin: 'subagent' } }, { engine: false }, { services: { headlessStartup: {} } }, { services: { sdkAppStartup: {} } }]) {
    await t.test(JSON.stringify(o), async (t2) => {
      const { queue, logged, world } = await open(t2, o)
      await queue()
      await logged('denied:inactive')
      await world.pass(QUIET_MS)
      assert.equal(world.asked.length, 0)
    })
  }
})

test('nested tool calls do not make a request stale', async (t) => {
  const { dsh, logged, rows } = await open(t)
  dsh.type('please go on')
  await dsh.step(150_000)
  await dsh.compactNow(HANDOFF)
  // A program calls tools of its own.
  for (let i = 0; i < 5; i += 1) dsh.tool('read', { parent: { token: 't0' } })
  dsh.end()
  await logged('queued')
  assert.ok(!(await rows()).some((row) => row.result === 'stale'))
})

test('an ACP app counts as interactive', async (t) => {
  const { queue, logged } = await open(t, { services: { acpAppStartup: {} } })
  await queue()
  await logged('queued')
})

test('the question is the last request plus one message', async (t) => {
  const { turn, world, dsh, logged, rows } = await open(t)
  world.answers = [WAIT]
  await turn(150_000)
  await world.pass(QUIET_MS)
  await logged('judge:wait')
  const [request] = dsh.requests
  assert.equal(request.effort, 'high')
  assert.equal(request.maxTokens, 8_000)
  assert.deepEqual(request.tools, [{ name: 'bash' }])
  assert.equal(request.toolHistory, 'TOOL HISTORY')
  assert.equal(request.sessionId, 's1')
  assert.equal(request.messages.length, dsh.agent.session.deriveMessages().length + 1)
  assert.deepEqual((await rows()).find((row) => row.result === 'judge:wait').cost, { input: 10, cacheRead: 900, cacheWrite: 0, output: 5 })
})

test('an answer that was cut off is a failure, not a verdict', async (t) => {
  const { turn, world, dsh, logged } = await open(t)
  dsh.ctx.llm.stream = async function* () {
    yield { text: 'COMPACT: all' }
    yield { finish: { kind: 'max-tokens' } }
  }
  await turn(150_000)
  await world.pass(QUIET_MS)
  await logged('judge:failed')
  assert.equal(world.compacted.length, 0)
})

test('the model\'s own notes wait for the next turn, and go when the compaction fails', async (t) => {
  await t.test('done', async (t2) => {
    const { turn, world, dsh, logged } = await open(t2)
    await turn(150_000)
    await world.pass(QUIET_MS)
    await logged('quiet')
    assert.equal(dsh.isRunning(), false)
    assert.match(dsh.waiting().join(), /keep port 8431/)
  })
  for (const outcome of /** @type {const} */ (['nothing', 'overloaded', 'stopped'])) {
    await t.test(outcome, async (t2) => {
      const { turn, world, dsh, logged } = await open(t2)
      world.outcomes = [outcome]
      await turn(150_000)
      await world.pass(QUIET_MS)
      await logged('quiet:failed')
      assert.deepEqual(dsh.waiting(), [])
    })
  }
  await t.test('no answer', async (t2) => {
    const { turn, world, dsh, logged } = await open(t2)
    dsh.ctx.get('compaction').compactNow = () => new Promise(() => {})
    await turn(150_000)
    await world.pass(QUIET_MS)
    await world.pass(10 * 60_000)
    await logged('quiet:failed')
    assert.deepEqual(dsh.waiting(), [])
  })
})

test('the turn of a message typed during a quiet compaction hears of it only when it worked', async (t) => {
  for (const [outcome, isNoted] of /** @type {const} */ ([[{ after: 40_000 }, true], ['overloaded', false], ['nothing', false]])) {
    await t.test(JSON.stringify(outcome), async (t2) => {
      const { turn, world, dsh, logged } = await open(t2)
      /** @type {(outcome: import('../stubs/world.js').Outcome) => void} */
      let finish = () => {}
      world.outcomes = [new Promise((resolve) => { finish = resolve })]
      await turn(150_000)
      await world.pass(QUIET_MS)
      await world.until('the compaction', () => world.compacted.length === 1)
      dsh.type('wait, first the tests')
      finish(outcome)
      await logged(isNoted ? 'quiet' : 'quiet:failed')
      assert.equal(/keep port 8431/.test(await dsh.step(45_000)), isNoted)
    })
  }
})

test('a person who types while their /compact runs has taken over: nothing is submitted', async (t) => {
  const { queue, world, dsh, logged } = await open(t)
  await queue()
  dsh.record('compaction/start', { turn: null })
  dsh.emit('agent/inbox/inserted', { agent: dsh.agent, message: typed('wait, first the tests') })
  dsh.record('compaction/end')
  dsh.type('go')
  await dsh.step(45_000)
  dsh.end()
  await world.pass(1_500)
  await logged('preempted')
  await world.pass(0)
  assert.deepEqual(world.submitted, [])
})

test('a message typed during our compaction starts the turn, so nothing else is submitted', async (t) => {
  const { queue, world, dsh, logged } = await open(t)
  /** @type {(outcome: { after: number }) => void} */
  let finish = () => {}
  world.outcomes = [new Promise((resolve) => { finish = resolve })]
  await queue()
  await world.pass(1_500)
  await world.until('the compaction', () => world.compacted.length === 1)
  dsh.type('wait, first the tests')
  finish({ after: 40_000 })
  await logged('done')
  await world.pass(0)
  assert.deepEqual(world.submitted, [])
  assert.equal(dsh.isRunning(), true)
})

test('agent mail does not stand in for the person: the task goes on', async (t) => {
  const { queue, world, dsh } = await open(t)
  await queue()
  dsh.type(MAIL)
  await dsh.step(151_000)
  dsh.end()
  await world.pass(1_500)
  await world.until('the continuation', () => world.submitted.length === 1)
})

test('a typed message taken back lets the queue go on', async (t) => {
  const { queue, world, dsh, logged } = await open(t)
  await queue()
  const message = typed('never mind')
  dsh.emit('agent/inbox/inserted', { agent: dsh.agent, message })
  await world.pass(1_500)
  assert.equal(world.compacted.length, 0)
  dsh.emit('agent/inbox/discarded', { agent: dsh.agent, message })
  await world.pass(1_500)
  await logged('done')
})

test('a message typed during the turn gets the next turn, so nothing else is submitted', async (t) => {
  const { world, dsh, logged } = await open(t)
  dsh.type('please go on')
  await dsh.step(150_000)
  await dsh.compactNow(HANDOFF)
  dsh.type('and the tests')
  dsh.end()
  assert.equal(dsh.isRunning(), true)
  await dsh.step(151_000)
  dsh.end()
  await world.pass(1_500)
  await logged('done')
  await world.pass(0)
  assert.deepEqual(world.submitted, [])
})

test('a person who took over learns with their next message that the compaction failed', async (t) => {
  const { queue, turn, world, dsh, logged } = await open(t)
  world.outcomes = ['nothing']
  await queue()
  await turn(151_000)
  await world.pass(1_500)
  await logged('failed')
  dsh.type('and now?')
  assert.match(await dsh.step(152_000), /nothing to compact yet/)
})

test('no question while /compact runs', async (t) => {
  const { turn, world, dsh } = await open(t)
  await turn(150_000)
  dsh.record('compaction/start', { turn: null })
  await world.pass(QUIET_MS)
  assert.equal(world.asked.length, 0)
})

test('/compact between turns ends the quiet period and is logged', async (t) => {
  const { turn, world, dsh, logged } = await open(t)
  await turn(150_000)
  dsh.hostCompacts(40_000)
  await logged('host-compact')
  await world.pass(QUIET_MS)
  assert.equal(world.asked.length, 0)
})

test('a failed compaction of the host changes nothing', async (t) => {
  const { turn, world, dsh, rows, logged } = await open(t)
  await turn(150_000)
  dsh.record('compaction/start', { turn: null })
  dsh.record('compaction/end', { error: 'overloaded' })
  await world.pass(QUIET_MS)
  await logged('quiet')
  assert.equal((await rows()).some((row) => row.result === 'host-compact'), false)
})

test('the first step answers the person; the size line comes with the second', async (t) => {
  const { dsh } = await open(t)
  dsh.type('please go on')
  assert.doesNotMatch(await dsh.step(300_000), /compact_now/)
  assert.match(await dsh.step(301_000), /compact_now/)
})

test('the engine compacts before the size is read', async (t) => {
  const { world, dsh } = await open(t)
  dsh.ctx.on('agent/pre-step', async (/** @type {unknown} */ _payload, /** @type {() => unknown} */ next) => {
    dsh.hostCompacts(40_000)
    return next()
  })
  dsh.type('please go on')
  await dsh.step(300_000)
  await dsh.step(300_000)
  assert.equal(world.tokens, 40_000)
  assert.doesNotMatch(await dsh.step(300_000), /compact_now/)
})

test('a rejected step stays rejected, and the size line waits for the next', async (t) => {
  const { dsh } = await open(t)
  dsh.type('please go on')
  await dsh.step(60_000)
  let isRejecting = true
  /** @type {unknown} */
  let seen
  dsh.ctx.on('agent/pre-step', async (/** @type {unknown} */ _payload, /** @type {() => unknown} */ next) => (isRejecting ? { kind: 'reject' } : next()))
  dsh.ctx.on('agent/pre-step', async (/** @type {unknown} */ _payload, /** @type {() => Promise<unknown>} */ next) => {
    seen = await next()
    return { kind: 'enter', messages: [] }
  }, { prepend: true })
  await dsh.step(300_000)
  assert.deepEqual(seen, { kind: 'reject' })
  isRejecting = false
  await dsh.step(300_000)
  assert.match(JSON.stringify(seen), /compact_now/)
})

test('the handoff quotes only what a person typed', async (t) => {
  const { dsh, world, rows, logged } = await open(t)
  dsh.record('user/message', typed('[Orca: message from the chat]\nBuild the parser.'))
  dsh.record('user/message', typed(MAIL))
  dsh.record('user/message', createUserMessage({ content: [{ type: 'text', text: 'SUMMARY' }], source: { kind: 'checkpoint' } }))
  dsh.type('please go on')
  await dsh.step(150_000)
  await dsh.compactNow(HANDOFF)
  await logged('queued')
  const { file } = (await rows()).find((row) => row.result === 'queued')
  const text = await world.read(file.replaceAll('\\', '/').slice(world.dir.length + 1))
  assert.match(text, /Build the parser\./)
  assert.match(text, /please go on/)
  assert.doesNotMatch(text, /Agent mail|SUMMARY|Orca:/)
})

test('enabled: false registers nothing', async (t) => {
  const { dsh } = await open(t, { options: { enabled: false } })
  assert.equal(dsh.tools.size + dsh.commands.size, 0)
})

test('an app without slash commands still gets the tool', async (t) => {
  const { dsh } = await open(t, { services: { commands: null } })
  assert.deepEqual([...dsh.tools.keys()], ['compact_now'])
  assert.equal(dsh.commands.size, 0)
})

test('/compact-wise shows the lines, and with now compacts', async (t) => {
  const { dsh, turn, world } = await open(t)
  await turn(150_000)
  const run = dsh.commands.get('compact-wise').handler
  assert.match((await run({ agent: dsh.agent, rawInput: '' })).text, /150k/)
  assert.equal(world.compacted.length, 0)
  assert.equal((await run({ agent: dsh.agent, rawInput: 'now' })).kind, 'success')
  assert.equal(world.compacted.length, 1)
  const subagent = { ...dsh.agent, session: { ...dsh.agent.session, header: { delegationDepth: 1 } } }
  assert.equal((await run({ agent: subagent, rawInput: '' })).kind, 'error')
})

test('a first turn of a single request counts as work', async (t) => {
  const { turn, world, logged } = await open(t)
  world.answers = [WAIT]
  await turn(150_000)
  await world.pass(QUIET_MS)
  await logged('judge:wait')
  assert.equal(world.asked.length, 1)
})

test('unloading the plugin takes back the tool, the command and the queue', async (t) => {
  const { dsh, queue, world, logged } = await open(t)
  await queue()
  dsh.unload()
  await logged('closed')
  await world.pass(1_500)
  assert.equal(world.compacted.length, 0)
  assert.equal(dsh.tools.size + dsh.commands.size, 0)
})
