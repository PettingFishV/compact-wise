import assert from 'node:assert/strict'
import test from 'node:test'
import { asSent } from '../../hosts/pi/ask.js'
import { recall } from '../../hosts/pi/recall.js'
import { handoffAsSummary } from '../../hosts/pi/session.js'
import { startPi } from '../stubs/pi-host.js'
import { WAIT, createWorld } from '../stubs/world.js'

/** @typedef {import('../../hosts/pi/types.d.ts').Entry} Entry */
/** @typedef {import('../../hosts/pi/types.d.ts').Message} Message */

const HANDOFF = { node: 'parser done', next_step: 'write the printer', pending: ['open the PR'] }
const QUIET_MS = 3 * 60_000
const SETTLE_MS = 1_500
const MAIL = '[Agent mail. Not typed by the user.]\nFrom: worker\n\ndone'

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startPi>[1]} [o] */
async function open(t, o) {
  const world = await createWorld(t)
  await world.put('profile.json', JSON.stringify({ byProject: { '/p': { p: 40_000, n: 3 } } }))
  const pi = await startPi(world, o)
  const rows = async () => (await world.read('log.jsonl')).split('\n').filter(Boolean).map((line) => JSON.parse(line))
  return {
    world,
    pi,
    rows,
    /** @param {string} result */
    logged: (result) => world.until(result, async () => (await rows()).some((row) => row.result === result)),
    /** @param {number} tokens */
    async turn(tokens) {
      await pi.type('please go on')
      await pi.step(tokens)
      await pi.end()
    },
    async queue() {
      await pi.type('please go on')
      await pi.step(150_000)
      const text = await pi.compactNow(HANDOFF)
      await pi.end()
      return text
    },
    async lines() {
      await pi.commands.get('compact-wise').handler('', pi.ctx)
      return pi.shown.at(-1) ?? ''
    },
  }
}
/** An outcome that comes when told. @param {import('../stubs/world.js').World} world */
function holdOutcome(world) {
  /** @type {(outcome: import('../stubs/world.js').Outcome) => void} */
  let finish = () => {}
  world.outcomes = [new Promise((resolve) => { finish = resolve })]
  return (/** @type {import('../stubs/world.js').Outcome} */ outcome) => finish(outcome)
}

// ---- start ----

test('without dataDir the log goes under the agent directory', async (t) => {
  const world = await createWorld(t)
  const old = process.env.PI_CODING_AGENT_DIR
  t.after(() => { if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old })
  process.env.PI_CODING_AGENT_DIR = world.dir
  await startPi(world, { settings: { 'compact-wise': { dataDir: '' } } })
  assert.equal(JSON.parse(await world.read('compact-wise/log.jsonl')).host, 'pi')
})

test('Pi\'s own invalid settings keep their defaults and are reported', async (t) => {
  const own = { strategy: 'handof', recall: 'no', status: 1 }
  const { pi, turn, rows, logged } = await open(t, { settings: { 'compact-wise': own } })
  assert.ok(pi.tools.has('compact_wise_recall'))
  await turn(150_000)
  await logged('config-invalid')
  assert.deepEqual((await rows()).find((row) => row.result === 'config-invalid').keys, Object.keys(own))
})

test('where the process ends with the turn, in a pi-subagents child, or when off, nothing is registered', async (t) => {
  for (const o of /** @type {const} */ ([{ mode: 'print' }, { mode: 'json' }, { child: true }, { settings: { 'compact-wise': { enabled: false } } }])) {
    await t.test(JSON.stringify(o), async (t2) => {
      const { pi, turn, world, rows } = await open(t2, o)
      assert.equal(pi.tools.size + pi.commands.size, 0)
      await turn(150_000)
      await world.pass(QUIET_MS)
      assert.equal(world.asked.length, 0)
      assert.deepEqual((await rows()).map((row) => row.result), ['loaded'])
    })
  }
})

test('an RPC client counts as interactive', async (t) => {
  const { queue, logged } = await open(t, { mode: 'rpc' })
  await queue()
  await logged('queued')
})

test('tools missing from the restored set are switched on, the others stay', async (t) => {
  for (const [activeTools, now] of [[['read', 'bash'], ['read', 'bash', 'compact_now', 'compact_wise_recall']], [['read', 'compact_now'], ['read', 'compact_now', 'compact_wise_recall']]]) {
    await t.test(activeTools.join(), async (t2) => assert.deepEqual((await open(t2, { activeTools })).pi.activeTools, now))
  }
})

test('recall: false leaves the tool out, and the session file is named instead', async (t) => {
  const { pi, queue, world, logged } = await open(t, { settings: { 'compact-wise': { recall: false } } })
  assert.deepEqual([...pi.tools.keys()], ['compact_now'])
  assert.equal(pi.activeTools.includes('compact_wise_recall'), false)
  await queue()
  await world.pass(SETTLE_MS)
  await logged('continued')
  assert.match(world.submitted[0], /C:\/sessions\/s1\.jsonl/)
})

test('the continuation names the recall tool, and the start of its run is the receipt', async (t) => {
  const { queue, world, logged, rows } = await open(t)
  await queue()
  await world.pass(SETTLE_MS)
  await logged('continued')
  assert.match(world.submitted[0], /compact_wise_recall/)
  await world.pass(30_000)
  assert.equal((await rows()).some((row) => row.result === 'error'), false)
})

// ---- size and price ----

test('the limit is the window minus the reserve, and a setting for the model comes first', async (t) => {
  /** @param {RegExp} limit @param {import('../../hosts/pi/types.d.ts').Settings['compaction']} [compaction] */
  const check = (limit, compaction) => t.test(limit.source, async (t2) => {
    const { turn, lines } = await open(t2, { settings: { compaction }, model: { contextWindow: 200_000 } })
    await turn(60_000)
    assert.match(await lines(), limit)
  })
  await check(/184k/)
  await check(/149k/, { reserveTokens: 51_000 })
  await check(/117k/, { reserveTokens: 51_000, modelOverrides: { 'acme/big': { reserveTokens: 83_000 } } })
})

test('the price of the model moves the lines; all zero counts as unknown', async (t) => {
  for (const [cost, asked] of /** @type {const} */ ([[{ input: 0, cacheRead: 0 }, 0], [{ input: 1, cacheRead: 0.5 }, 1]])) {
    await t.test(JSON.stringify(cost), async (t2) => {
      const { turn, world } = await open(t2, { model: { cost } })
      await turn(100_000)
      await world.pass(QUIET_MS)
      assert.equal(world.asked.length, asked)
    })
  }
})

test('right after a compaction the size is unknown', async (t) => {
  const { turn, pi, lines } = await open(t)
  await turn(150_000)
  await pi.hostCompacts(40_000)
  assert.doesNotMatch(await lines(), /40k|150k/)
})

test('the status shows in the footer, unless switched off', async (t) => {
  for (const [status, isShown] of /** @type {const} */ ([[true, true], [false, false]])) {
    await t.test(String(status), async (t2) => {
      const { turn, pi } = await open(t2, { settings: { 'compact-wise': { status } } })
      await turn(60_000)
      assert.equal(pi.statuses.length > 0, isShown)
    })
  }
})

// ---- the side question ----

test('the question is the last request, its answer and one message', async (t) => {
  const { pi, world, logged, rows } = await open(t)
  world.answers = [WAIT]
  await pi.type('please go on')
  await pi.step(150_000)
  await pi.tool('read', {}, 'file text')
  await pi.end()
  await world.pass(QUIET_MS)
  await logged('judge:wait')
  const [{ request, options }] = pi.requests
  assert.deepEqual(request.messages.map((/** @type {Message} */ m) => m.role), ['system', 'user', 'assistant', 'toolResult', 'user'])
  assert.equal(options.sessionId, 's1')
  assert.equal(options.reasoning, 'high')
  assert.equal(options.disableContinuation, true)
  assert.deepEqual((await rows()).find((row) => row.result === 'judge:wait').cost, { input: 10, cacheRead: 900, cacheWrite: 0, output: 5 })
  assert.deepEqual(pi.usageRows.map((/** @type {any} */ row) => [row.kind, row.model]), [['compact-wise-judge', 'big']])
})

test('an answer that was cut off is a failure, not a verdict', async (t) => {
  const { pi, turn, world, logged } = await open(t)
  pi.reply = { stopReason: 'length' }
  await turn(150_000)
  await world.pass(QUIET_MS)
  await logged('judge:failed')
  assert.equal(world.compacted.length, 0)
})

test('another model or branch, or a failed request, leaves nothing to ask with', async (t) => {
  for (const change of ['model_select', 'session_tree', 'error']) {
    await t.test(change, async (t2) => {
      const { pi, turn, world, logged } = await open(t2)
      await turn(150_000)
      if (change === 'error') {
        await pi.type('go on')
        await pi.step(151_000)
        await pi.end({ stopReason: 'error' })
      } else await pi.emit(change)
      await world.pass(QUIET_MS)
      await logged('judge:failed')
      assert.equal(world.asked.length, 0)
    })
  }
})

test('hidden tools are taken out, and a forced prompt stands alone, as Pi sends them', () => {
  /** @type {Message[]} */
  const messages = [
    { role: 'system', content: 'You are Pi.', toolsAdded: [{ name: 'read' }, { name: 'secret' }], timestamp: 7 },
    { role: 'user', content: 'hi' },
    { role: 'system', content: '', toolsRemoved: [{ name: 'secret' }], timestamp: 8 },
  ]
  assert.equal(asSent({ messages, prompt: 'You are Pi.', hidden: [] }), messages)
  assert.deepEqual(asSent({ messages, prompt: 'You are Pi.', hidden: ['secret'] }), [
    { role: 'system', content: 'You are Pi.', toolsAdded: [{ name: 'read' }], timestamp: 7 },
    messages[1],
    { role: 'system', content: '', timestamp: 8 },
  ])
  assert.deepEqual(asSent({ messages, prompt: 'Forced.', hidden: [] }), [
    { role: 'system', content: 'Forced.', toolsAdded: [{ name: 'read' }], timestamp: 7 },
    messages[1],
  ])
})

test('the hidden tools of the run are left out of the question', async (t) => {
  const { pi, turn, world } = await open(t)
  pi.hiddenTools = ['bash']
  await turn(150_000)
  await world.pass(QUIET_MS)
  await world.until('the question', () => pi.requests.length === 1)
  assert.deepEqual(pi.requests[0].request.messages[0].toolsAdded, [{ name: 'read' }])
})

test('blocked images are replaced as Pi does, in one piece', async (t) => {
  for (const blockImages of [true, false]) {
    await t.test(String(blockImages), async (t2) => {
      const { pi, world } = await open(t2, { settings: { images: { blockImages } } })
      const image = { type: 'image', data: 'AAAA' }
      await pi.type('please look')
      await pi.step(150_000)
      await pi.tool('read', { content: [{ type: 'text', text: 'two pictures' }, image, image] })
      await pi.end()
      await world.pass(QUIET_MS)
      await world.until('the question', () => pi.requests.length === 1)
      const { content } = pi.requests[0].request.messages.at(-2)
      assert.deepEqual(content.slice(1), blockImages ? [{ type: 'text', text: 'Image reading is disabled.' }] : [image, image])
    })
  }
})

// ---- who speaks ----

test('the task goes on after a message during the run, and the model hears of it when a person wrote it', async (t) => {
  for (const [text, isNoted] of /** @type {const} */ ([['and the tests', true], [MAIL, false]])) {
    await t.test(text, async (t2) => {
      const { pi, world, logged } = await open(t2)
      await pi.type('please go on')
      await pi.step(150_000)
      await pi.compactNow(HANDOFF)
      await pi.type(text)
      await pi.end()
      await world.pass(SETTLE_MS)
      await logged('continued')
      assert.equal(world.submitted.length, 1)
      assert.equal(/The user wrote after this handoff/.test(world.submitted[0]), isNoted)
    })
  }
})

test('a message typed during our compaction starts the run, so nothing else is submitted', async (t) => {
  const { pi, queue, world, logged } = await open(t)
  const finish = holdOutcome(world)
  await queue()
  await world.pass(SETTLE_MS)
  await world.until('the compaction', () => world.compacted.length === 1)
  await pi.type('wait, first the tests')
  finish({ after: 40_000 })
  await logged('done')
  await world.pass(0)
  assert.deepEqual(world.submitted, [])
  assert.equal(pi.isRunning(), true)
})

test('a failure that only sounds like a stop by the person is not one: the task goes on', async (t) => {
  for (const [outcome, result] of /** @type {const} */ ([['timeout', 'retry'], ['vetoed', 'resumed'], ['stopped', 'aborted']])) {
    await t.test(outcome, async (t2) => {
      const { queue, world, logged } = await open(t2)
      world.outcomes = [outcome, { after: 40_000 }]
      await queue()
      await world.pass(SETTLE_MS)
      await logged(result)
    })
  }
})

test('a message typed during a compaction that fails for good also comes first', async (t) => {
  const { pi, queue, world, logged } = await open(t)
  const finish = holdOutcome(world)
  await queue()
  await world.pass(SETTLE_MS)
  await world.until('the compaction', () => world.compacted.length === 1)
  await pi.type('wait, first the tests')
  finish('nothing')
  await logged('failed')
  await world.pass(0)
  assert.deepEqual(world.submitted, [])
  assert.equal(pi.isRunning(), true)
})

test('neither agent mail nor another extension stands in for the person: the task goes on', async (t) => {
  for (const [text, source] of /** @type {const} */ ([[MAIL, 'interactive'], ['run the checks', 'extension']])) {
    await t.test(source, async (t2) => {
      const { pi, queue, world } = await open(t2)
      await queue()
      await pi.type(text, source)
      await pi.step(151_000)
      await pi.end()
      await world.pass(SETTLE_MS)
      await world.until('the continuation', () => world.submitted.length === 1)
    })
  }
})

test('the source of one message does not stick to the next', async (t) => {
  const { pi, queue, turn, world, logged } = await open(t)
  await queue()
  await pi.type('run the checks', 'extension')
  await pi.step(151_000)
  await pi.end()
  await turn(151_000)
  await world.pass(SETTLE_MS)
  await logged('done')
  await world.pass(0)
  assert.deepEqual(world.submitted, [])
})

test('the handoff quotes only what a person typed', async (t) => {
  const { pi, rows, logged, world } = await open(t)
  for (const text of ['[Orca: message from the chat]\nBuild the parser.', MAIL]) {
    await pi.type(text)
    await pi.step(60_000)
    await pi.end()
  }
  await pi.hostCompacts(40_000)
  await pi.type('please go on')
  await pi.step(150_000)
  await pi.compactNow(HANDOFF)
  await logged('queued')
  const { file } = (await rows()).find((row) => row.result === 'queued')
  const text = await world.read(file.slice(world.dir.length + 1))
  assert.match(text, /Build the parser\./)
  assert.match(text, /please go on/)
  assert.doesNotMatch(text, /Agent mail|what Pi summarized|on it|Orca:/)
})

test('a command of the person in the shell starts the quiet period again', async (t) => {
  const { pi, turn, world, logged } = await open(t)
  await turn(150_000)
  await world.pass(QUIET_MS - 1_000)
  await pi.emit('user_bash')
  await world.pass(QUIET_MS - 1_000)
  assert.equal(world.asked.length, 0)
  await world.pass(1_000)
  await logged('quiet')
})

test('a command in the shell during a run does not end it', async (t) => {
  const { pi, world, rows } = await open(t)
  await pi.type('please go on')
  await pi.step(150_000)
  await pi.compactNow(HANDOFF)
  await pi.emit('user_bash')
  await world.pass(SETTLE_MS)
  assert.deepEqual((await rows()).map((row) => row.result), ['loaded', 'queued'])
})

// ---- lines for the model ----

test('the size line comes in a tool result and keeps what the tool returned', async (t) => {
  const { pi } = await open(t)
  await pi.type('please go on')
  await pi.step(300_000)
  assert.equal(await pi.tool('read'), undefined)
  await pi.step(301_000)
  assert.equal(await pi.tool('read', { parentToolCallId: 'c0' }), undefined)
  const changed = await pi.tool('read', { structuredContent: { rows: 2 } }, 'file text')
  assert.equal(changed.content[0].text, 'file text')
  assert.match(changed.content[1].text, /compact_now/)
  assert.deepEqual(changed.structuredContent, { rows: 2 })
})

test('nested tool calls do not make a request stale', async (t) => {
  const { pi, world, logged } = await open(t)
  await pi.type('please go on')
  await pi.step(150_000)
  await pi.compactNow(HANDOFF)
  for (let i = 0; i < 5; i += 1) await pi.tool('read', { parentToolCallId: 'c0' })
  await pi.end()
  await world.pass(SETTLE_MS)
  await logged('done')
})

test('a queued compact_now ends the turn, a refused one does not', async (t) => {
  const { pi } = await open(t)
  /** @param {object} args */
  const call = (args) => pi.tools.get('compact_now')?.execute('c1', args, undefined, undefined, pi.ctx)
  await pi.type('please go on')
  await pi.step(150_000)
  assert.equal((await call({ node: 'x' }))?.terminate, undefined)
  assert.equal((await call(HANDOFF))?.terminate, true)
})

test('below the floor the person is asked, where Pi can ask', async (t) => {
  for (const [o, confirms, result] of /** @type {const} */ ([[{}, true, 'queued'], [{}, false, 'denied:declined'], [{ hasUI: false }, false, 'queued']])) {
    await t.test(JSON.stringify([o, confirms]), async (t2) => {
      const { pi, logged } = await open(t2, o)
      pi.confirms = confirms
      await pi.type('compact now please')
      await pi.step(60_000)
      await pi.compactNow({ ...HANDOFF, user_requested: true })
      await logged(result)
      assert.equal(pi.shown.some((text) => text.startsWith('confirm:')), !('hasUI' in o))
    })
  }
})

test('/compact-wise shows the lines, and with now compacts', async (t) => {
  const { pi, turn, world, lines } = await open(t)
  await turn(150_000)
  assert.match(await lines(), /150k/)
  assert.equal(world.compacted.length, 0)
  await pi.commands.get('compact-wise').handler('now', pi.ctx)
  assert.equal(world.compacted.length, 1)
})

// ---- compaction ----

test('Pi gets the handoff as instructions', async (t) => {
  const { pi, queue, world, logged } = await open(t)
  await queue()
  await world.pass(SETTLE_MS)
  await logged('done')
  assert.match(pi.instructions[0] ?? '', /write the printer/)
  assert.equal(pi.entries.find((entry) => entry.type === 'compaction')?.summary, 'what Pi summarized')
})

test('with strategy handoff the handoff is the summary; a quiet compaction keeps Pi\'s', async (t) => {
  const settings = { 'compact-wise': { strategy: 'handoff' } }
  const summaryOf = (/** @type {Awaited<ReturnType<typeof startPi>>} */ pi) => pi.entries.find((entry) => entry.type === 'compaction')?.summary ?? ''
  await t.test('compact_now', async (t2) => {
    const { pi, queue, world, rows, logged } = await open(t2, { settings })
    await queue()
    await world.pass(SETTLE_MS)
    await logged('done')
    const { file } = (await rows()).find((row) => row.result === 'queued')
    assert.equal(summaryOf(pi), await world.read(file.slice(world.dir.length + 1)))
    assert.match(summaryOf(pi), /write the printer/)
  })
  await t.test('quiet', async (t2) => {
    const { pi, turn, world, logged } = await open(t2, { settings })
    await turn(150_000)
    await world.pass(QUIET_MS)
    await logged('quiet')
    assert.equal(summaryOf(pi), 'what Pi summarized')
  })
  await t.test('of Pi itself', async (t2) => {
    const { pi, turn } = await open(t2, { settings })
    await turn(150_000)
    await pi.hostCompacts(40_000)
    assert.equal(summaryOf(pi), 'what Pi summarized')
  })
})

test('a handoff file that is gone leaves the summary to Pi', async () => {
  const request = { kind: /** @type {const} */ ('handoff'), handoffFile: 'no/such/file.md', signal: new AbortController().signal }
  assert.equal(await handoffAsSummary(request, { preparation: { firstKeptEntryId: 'e1', tokensBefore: 1 } }), undefined)
})

test('a busy agent is not stopped: the compaction waits', async (t) => {
  const { pi, queue, world, logged } = await open(t)
  const { isIdle } = pi.ctx
  pi.ctx.isIdle = () => false
  await queue()
  await world.pass(SETTLE_MS)
  await logged('retry')
  assert.equal(world.compacted.length, 0)
  pi.ctx.isIdle = isIdle
  await world.pass(2_000)
  await logged('done')
})

test('a compaction without an end is stopped through Pi', async (t) => {
  const { pi, turn, world, logged } = await open(t)
  holdOutcome(world)
  await turn(150_000)
  await world.pass(QUIET_MS)
  await world.until('the compaction', () => world.compacted.length === 1)
  await world.pass(10 * 60_000)
  await logged('quiet:failed')
  await world.until('Pi to be idle', () => pi.ctx.isIdle())
})

test('a continuation that starts no run is an error, and comes with the next message', async (t) => {
  const { pi, queue, world, logged } = await open(t)
  pi.isDeaf = true
  await queue()
  await world.pass(SETTLE_MS)
  await logged('continued')
  await world.pass(30_000)
  await logged('error')
  assert.match(await world.read('log.jsonl'), /Pi started no turn/)
  assert.match(pi.shown.at(-1) ?? '', /^warning: /)
  await pi.type('and now?')
  assert.match(await pi.step(45_000), /write the printer/)
})

test('/compact ends the quiet period and is logged; a failed one changes nothing', async (t) => {
  await t.test('done', async (t2) => {
    const { pi, turn, world, logged, rows } = await open(t2)
    await turn(150_000)
    await pi.hostCompacts(40_000)
    await logged('host-compact')
    assert.equal((await rows()).find((row) => row.result === 'host-compact').before, 150_000)
    await world.pass(QUIET_MS)
    assert.equal(world.asked.length, 0)
  })
  await t.test('running', async (t2) => {
    const { pi, turn, world } = await open(t2)
    await turn(150_000)
    await pi.emit('session_before_compact', { preparation: {} })
    await world.pass(QUIET_MS)
    assert.equal(world.asked.length, 0)
  })
  await t.test('failed', async (t2) => {
    const { pi, turn, world, logged, rows } = await open(t2)
    await turn(150_000)
    await pi.emit('session_before_compact', { preparation: {} })
    await pi.emit('session_compact_failed', { aborted: false })
    await world.pass(QUIET_MS)
    await logged('quiet')
    assert.equal((await rows()).some((row) => row.result === 'host-compact'), false)
  })
})

// ---- recall ----

/** @type {Entry[]} */
const HISTORY = [
  { type: 'message', id: 'a1', timestamp: 'T1', message: { role: 'user', content: 'Use port 8431.' } },
  { type: 'message', id: 'a2', timestamp: 'T2', message: { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: `${'x'.repeat(500)}PORT 8431${'y'.repeat(7_000)}` }] } },
  { type: 'message', id: 'a3', timestamp: 'T3', message: { role: 'system', content: 'port of the prompt' } },
  { type: 'compaction', id: 'a4', timestamp: 'T4', summary: 'The port is set.' },
  { type: 'custom_message', id: 'a5', timestamp: 'T5', customType: 'other', content: 'port note' },
  { type: 'custom_message', id: 'a6', timestamp: 'T6', customType: 'compact-wise-note', content: 'port of ours' },
  { type: 'custom_message', id: 'a7', timestamp: 'T7', customType: 'evercontext-continuation', content: 'port of ours, earlier name' },
]

test('recall finds words in any case, in what the model could have seen', () => {
  const text = recall(HISTORY, { query: 'port' })
  assert.match(text, /^4 matches, showing 1-4:/)
  assert.match(text, /\[toolResult:read, entry a2, T2\] \.\.\.x+PORT 8431y+\.\.\./)
  assert.match(text, /compaction, entry a4/)
  assert.match(text, /custom:other, entry a5/)
  assert.doesNotMatch(text, /a3|a6|a7/)
  assert.ok(text.length < 1_000)
})

test('recall takes a pattern, and reads a broken one as words', () => {
  assert.match(recall(HISTORY, { query: '/port\\s\\d+\\./' }), /^1 matches/)
  assert.match(recall(HISTORY, { query: '/PORT IS/' }), /^1 matches/)
  assert.match(recall(HISTORY, { query: '/(/' }), /^No match/)
})

test('recall pages', () => {
  assert.match(recall(HISTORY, { query: 'port', limit: 1, offset: 1 }), /^4 matches, showing 2-2:\n- \[toolResult:read/)
  assert.match(recall(HISTORY, { query: 'port', offset: 9 }), /none at offset 9/)
  assert.match(recall(HISTORY, {}), /^4 matches/)
})

test('recall reads one entry, cut at 6,000 characters', () => {
  assert.match(recall(HISTORY, { entry_id: 'a1' }), /^\[user, entry a1, T1\]\nUse port 8431\.$/)
  const text = recall(HISTORY, { entry_id: 'a2' })
  assert.match(text, /\[cut: 7509 characters in all\]$/)
  assert.ok(text.length < 6_100)
  assert.match(recall(HISTORY, { entry_id: 'zz' }), /^No match/)
})

test('the recall tool reads the whole session', async (t) => {
  const { pi, turn } = await open(t)
  await turn(60_000)
  await pi.hostCompacts(40_000)
  const found = await pi.tools.get('compact_wise_recall')?.execute('c1', { query: 'please go on' }, undefined, undefined, pi.ctx)
  assert.match(found?.content[0].text ?? '', /^1 matches/)
})
