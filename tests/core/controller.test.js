import assert from 'node:assert/strict'
import test from 'node:test'
import { FINAL, MIN, SIZE, deferred, fakeHost, settle } from './fakes.js'

const ARGS = { node: 'N', next_step: 'NEXT' }
const PROFILE = '/data/profile.json'
const FIX_IT = '\u{628a}\u{8fd9}\u{4e2a}\u{95ee}\u{9898}\u{4fee}\u{4e00}\u{4e0b}\u{ff0c}\u{7136}\u{540e}\u{544a}\u{8bc9}\u{6211}\u{7ed3}\u{679c}' // "fix this and tell me the result"
const MAIL = 'You have a new message from the coordinator. Please read it and reply to the thread.'
/** @param {string[]} lines */
const languageLines = (lines) => lines.filter((line) => /Language rules/.test(line))

// ---- steer ----

test('steer: one line at the steer line, again after each further 5% of the limit', () => {
  const s = fakeHost().open()
  const at = (/** @type {number} */ tokens) => {
    s.control.step({ ...s.usage(), tokens })
    return s.control.lines()[0]
  }
  assert.equal(at(194_999), undefined)
  assert.match(at(195_000) ?? '', /Context 19.5%\. Call compact_now/)
  assert.equal(at(234_999), undefined)
  assert.match(at(235_000) ?? '', /23.5%/)
  at(100_000)
  assert.ok(at(195_000), 'below the line it starts over')
})

test('steer: silent while a request is queued, in a subagent, and when off; quietCompact does not matter', async () => {
  const queued = fakeHost().open()
  await queued.turn(SIZE.large, { during: async () => {
    await queued.control.compactNow(ARGS)
    queued.control.step({ ...queued.usage(), tokens: SIZE.huge })
    assert.deepEqual(queued.control.lines(), [])
  } })
  const big = { ...queued.usage(), tokens: SIZE.huge }
  /** @param {ReturnType<ReturnType<typeof fakeHost>['open']>} s */
  const count = ({ control }) => {
    control.step(big)
    return control.lines().length
  }
  assert.equal(count(fakeHost().open({ subagent: true })), 0)
  assert.equal(count(fakeHost().open({ interactive: false })), 0)
  assert.equal(count(fakeHost({ config: { enabled: false } }).open()), 0)
  assert.equal(count(fakeHost({ config: { quietCompact: false } }).open()), 1)
})

test('steer: a line not delivered yet is dropped by the compact_now it asks for, and by a compaction', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(SIZE.huge, { during: async () => {
    await s.control.compactNow(ARGS)
    assert.deepEqual(s.control.lines(), [])
  } })
  const other = h.open()
  other.control.step({ ...other.usage(), tokens: SIZE.huge })
  other.control.hostCompacted({ after: 50_000 })
  assert.deepEqual(other.control.lines(), [])
  assert.ok(!h.results().includes('steer'))
})

test('steer: a reading of zero or garbage measures nothing', () => {
  const s = fakeHost().open()
  for (const tokens of [0, Number.NaN, -1]) s.control.step({ ...s.usage(), tokens })
  s.control.step({ tokens: SIZE.huge, limit: 0, shownOf: 1 })
  assert.deepEqual([s.status, s.control.lines()], [[], []])
})

// ---- P ----

test('P: the first request after a compaction is a sample, saved for the project and for all', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue()
  await h.pass(1_500)
  await s.turn(52_000)
  await s.turn(60_000)
  assert.deepEqual(JSON.parse(h.disk.get(PROFILE) ?? ''), { byProject: { '/p': { p: 52_000, n: 1 } }, global: { p: 52_000, n: 1 } })
  assert.deepEqual(h.log().filter((row) => row.result === 'p-sample').map((row) => [row.tokens, row.p]), [[52_000, 52_000]])
  assert.match(await s.control.command(''), /after a compaction 52k/)
})

test('P: a host that measures at once gives the sample itself, and the next request is none', async () => {
  const h = fakeHost({ caps: { exactAfter: true } })
  const s = h.open()
  await s.queue()
  await h.pass(1_500)
  await s.turn(52_000)
  assert.equal(JSON.parse(h.disk.get(PROFILE) ?? '').global.p, 40_000)
  assert.equal(JSON.parse(h.disk.get(PROFILE) ?? '').global.n, 1)
})

test('P: an unconfirmed compaction gives a sample only if the context shrank', async () => {
  for (const [tokens, n] of [[SIZE.large - 25_000, 0], [SIZE.large - 25_001, 1]]) {
    const h = fakeHost()
    const s = h.open()
    s.world.results = [{ ok: true, unconfirmed: true }]
    await s.queue()
    await h.pass(1_500)
    await s.turn(tokens)
    assert.equal(h.results().filter((result) => result === 'p-sample').length, n, String(tokens))
  }
})

test('P: the host\'s own compaction is a sample only where its tail is like ours', async () => {
  for (const learnFromHostCompaction of [true, false]) {
    const h = fakeHost({ caps: { learnFromHostCompaction } })
    const s = h.open()
    await s.turn(SIZE.huge)
    s.control.hostCompacted({ precompute: true })
    s.control.hostCompacted({ after: 50_000 })
    await s.turn(50_000)
    assert.equal(h.disk.has(PROFILE), learnFromHostCompaction)
  }
})

test('P: a saved profile sets the lines of a new session', async () => {
  const est = { p: 30_000, n: 3 }
  const h = fakeHost({ files: { [PROFILE]: JSON.stringify({ byProject: { '/p': est } }) } })
  assert.match(await h.open().control.command(''), /floor 65k, quiet 100k, steer 160k, after a compaction 30k/)
})

test('P: a corrupt profile reads as empty and is replaced by the next sample', async () => {
  const h = fakeHost({ files: { [PROFILE]: '{"byProject":' } })
  const s = h.open()
  assert.match(await s.control.command(''), /after a compaction 65k/)
  await s.queue()
  await h.pass(1_500)
  await s.turn(52_000)
  assert.equal(JSON.parse(h.disk.get(PROFILE) ?? '').global.p, 52_000)
})

test('P: a profile that cannot be read or written stops nothing', async () => {
  const h = fakeHost()
  h.host.files.read = async () => { throw new Error('EBUSY') }
  h.host.files.update = async () => { throw new Error('EPERM') }
  const s = h.open()
  await s.queue()
  await h.pass(1_500)
  await s.turn(52_000)
  assert.match(await s.control.command(''), /after a compaction 52k/)
  assert.deepEqual(h.log().filter((row) => row.result === 'error').map((row) => row.reason), ['EPERM'])
})

test('P: without a head, the first request is the guess, unless it belongs to an older conversation', async () => {
  for (const [first, p] of /** @type {const} */ ([[{ tokens: 30_000 }, '55k'], [{ tokens: 30_000, messages: 9 }, '90k']])) {
    const s = fakeHost().open({ head: undefined })
    s.control.step({ ...s.usage(), ...first })
    s.control.step({ ...s.usage(), tokens: 44_000 })
    assert.match(await s.control.command(''), new RegExp(`after a compaction ${p}`))
  }
})

// ---- language ----

test('language: the next 3 prompts after a compaction carry the rules, none before one', async () => {
  const h = fakeHost()
  const s = h.open()
  assert.deepEqual(languageLines(s.control.personPrompt('hi')), [])
  await s.queue({ language: { chat: 'Chinese', outputs: ['commits: English'] } })
  await h.pass(1_500)
  assert.match(s.submitted[0], /Chat: Chinese \| commits: English/)
  const counts = [1, 2, 3, 4].map(() => languageLines(s.control.personPrompt('hi')).length)
  assert.deepEqual(counts, [1, 1, 1, 0])
})

test('language: rules of an earlier compact_now hold in a later one', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue({ language: { chat: 'Maori' } })
  await h.pass(1_500)
  await s.turn(45_000)
  await s.queue()
  await h.pass(1_500)
  assert.match(s.submitted[1], /Chat: Maori/)
})

test('language: a Chinese chat that ends in English mail is never called English', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.texts = { first: FIX_IT, recent: [FIX_IT, ...Array(6).fill(MAIL)] }
  await s.queue()
  await h.pass(1_500)
  const seen = [s.submitted[0], s.compacted[0].instructions, ...h.disk.values(), ...s.control.personPrompt('hi')].join('\n')
  assert.doesNotMatch(seen, /Chat: |this language/)
})

test('language: a detected one is not repeated once the person writes another', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue()
  await h.pass(1_500)
  assert.match(s.submitted[0], /Chat: English/)
  assert.equal(languageLines(s.control.personPrompt('ok')).length, 1)
  assert.deepEqual(languageLines(s.control.personPrompt(FIX_IT)), [])
  assert.deepEqual(languageLines(s.control.personPrompt('ok')), [])
})

test('language: a detected one that was contradicted stays away after a compaction by the host', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue({ language: { outputs: ['commits: English'] } })
  await h.pass(1_500)
  s.control.personPrompt(FIX_IT)
  s.control.hostCompacted({ after: 50_000 })
  const [line] = languageLines(s.control.personPrompt('ok'))
  assert.match(line, /commits: English/)
  assert.doesNotMatch(line, /Chat: /)
})

test('language: a configured one is used whatever people type, and sets the language of our texts', async () => {
  const h = fakeHost({ config: { language: 'zh' } })
  const s = h.open()
  await s.queue()
  await h.pass(1_500)
  assert.ok(s.submitted[0].includes('\u{5bf9}\u{8bdd}\u{ff1a}\u{4e2d}\u{6587}'))
  assert.ok(s.compacted[0].instructions?.includes('\u{7528}\u{8fd9}\u{79cd}\u{8bed}\u{8a00}\u{5199}\u{6458}\u{8981}\u{ff1a}\u{4e2d}\u{6587}'))
})

// ---- the rest of the interface ----

test('sessions: two side by side share P and nothing else', async () => {
  const h = fakeHost()
  const a = h.open({ id: 'a' })
  const b = h.open({ id: 'b' })
  await a.queue({ language: { chat: 'Chinese' }, node: 'NODE A' })
  await b.turn(SIZE.large)
  await h.pass(1_500)
  assert.deepEqual([a.compacted.length, b.compacted.length, b.submitted.length], [1, 0, 0])
  assert.deepEqual(b.control.personPrompt('hi'), [])
  await b.turn(SIZE.large)
  await a.turn(45_000)
  await h.pass(3 * MIN)
  assert.deepEqual([a.asked.length, b.asked.length], [0, 1])
  assert.doesNotMatch(b.compacted[0].instructions ?? '', /NODE A|Chat: Chinese|OPEN/)
  assert.deepEqual(h.results('b'), ['judge:compact', 'quiet'])
  await a.turn(45_000)
  await b.turn(47_000)
  assert.equal(JSON.parse(h.disk.get(PROFILE) ?? '').byProject['/p'].n, 2)
})

test('config: invalid settings are told once, to a session with a person', async () => {
  const h = fakeHost({ config: { quietAfterMin: 'soon', enabled: 1 } })
  assert.deepEqual(h.open({ subagent: true }).notified, [])
  assert.deepEqual(h.open().notified, ['warn: evercontext: invalid settings, defaults used: enabled, quietAfterMin'])
  assert.deepEqual(h.open().notified, [])
  await settle()
  assert.deepEqual(h.log().map((row) => [row.result, row.keys]), [['config-invalid', ['enabled', 'quietAfterMin']]])
})

test('host compaction: it stops a quiet period', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(SIZE.large)
  s.control.hostCompacted({})
  await h.pass(60 * MIN)
  assert.equal(s.asked.length, 0)
})

test('host compaction: our own is not taken for one', async () => {
  const h = fakeHost()
  const s = h.open({ compact: async () => {
    s.control.hostCompacted({ after: 40_000 })
    return { ok: true, after: 40_000 }
  } })
  await s.queue()
  await h.pass(1_500)
  assert.deepEqual(h.results(), ['queued', 'done', 'continued'])
})

test('host compaction: it gets instructions, without the last answer in the middle of a turn', async () => {
  const s = fakeHost().open()
  assert.match(await s.control.autoInstructions() ?? '', /no handoff[^]*LAST ANSWER[^]*Please build/)
  s.control.turnStart('person')
  const during = await s.control.autoInstructions() ?? ''
  assert.ok(during.includes('Please build') && !during.includes('LAST ANSWER'))
  assert.equal(await fakeHost({ caps: { instructions: false } }).open().control.autoInstructions(), undefined)
  assert.equal(await fakeHost({ config: { enabled: false } }).open().control.autoInstructions(), undefined)
})

test('command: shows the size and the lines, or compacts now without a question', async () => {
  const h = fakeHost()
  const s = h.open()
  assert.match(await s.control.command(''), /^80k \/ 1000k \(8%\)\nfloor 100k, quiet 135k, steer 195k, after a compaction 65k, host compacts at 800k$/)
  assert.equal(await s.control.command(' NOW '), 'compacted 8% -> 4%')
  assert.deepEqual([s.asked.length, s.compacted.length, s.submitted.length], [0, 1, 0])
  assert.equal(h.log()[0].trigger, 'command')
  s.world.results = [FINAL]
  assert.match(await s.control.command('now'), /nothing to compact/)
})

test('command: refused while busy, queued or off', async () => {
  const s = fakeHost().open()
  s.control.turnStart('person')
  assert.match(await s.control.command('now'), /busy/)
  await s.queue()
  assert.match(await s.control.command('now'), /busy/)
  assert.equal(s.compacted.length, 0)
  assert.match(await fakeHost({ config: { enabled: false } }).open().control.command('now'), /off/)
  assert.match(await fakeHost().open({ usage: async () => undefined }).control.command(''), /not known/)
})

test('status: how far the quiet line is, and when it is passed', () => {
  const s = fakeHost().open()
  s.control.step({ ...s.usage(), tokens: 80_000 })
  s.control.step({ ...s.usage(), tokens: 150_000 })
  assert.deepEqual(s.status, ['idle: 55k to quiet line', 'idle: 15%, compacts when quiet'])
})

test('close: drops the queue, the timers and the question, and aborts a running compaction', async () => {
  const h = fakeHost()
  const queued = h.open({ id: 'queued' })
  const waiting = h.open({ id: 'waiting' })
  await queued.queue()
  await waiting.turn(SIZE.large)
  queued.control.close()
  waiting.control.close()
  await h.pass(60 * MIN)
  assert.deepEqual([h.timers(), queued.compacted.length, waiting.asked.length], [0, 0, 0])
  assert.deepEqual(h.results('queued'), ['queued', 'closed'])

  const running = h.open({ id: 'running' })
  const done = deferred()
  running.world.results = [done.promise]
  await running.queue()
  await h.pass(1_500)
  running.control.close()
  assert.equal(running.compacted[0].signal.aborted, true)
  done.resolve({ ok: true, after: 40_000 })
  await h.pass(MIN)
  assert.deepEqual(running.submitted, [])
  assert.equal((await running.control.compactNow(ARGS)).ok, false)
})

test('errors: no method throws or rejects, whatever the host does', async () => {
  const boom = () => { throw new Error('boom') }
  const h = fakeHost({ config: { quietGainK: 1, steerGainK: 1, nothing: 1, enabled: true, language: 'xx' } })
  Object.assign(h.host, { after: boom, now: boom })
  const s = h.open({
    usage: boom, head: boom, userTexts: boom, lastAnswer: boom, ask: boom, compact: boom, submit: boom, confirm: boom,
    status: boom, notify: boom, historyHint: boom,
  })
  const { control } = s
  /** @type {any} */
  const junk = undefined
  for (const arg of [junk, { ...ARGS, user_requested: true }]) {
    control.turnStart('person')
    control.step(junk)
    control.step({ ...s.usage(), tokens: SIZE.huge })
    assert.equal((await control.compactNow(arg)).ok, false)
    control.toolResult('Read')
    assert.ok(Array.isArray(control.lines()))
    control.turnEnd(junk)
    control.turnEnd({ aborted: false })
    await settle()
    assert.ok(Array.isArray(control.personPrompt(junk)))
    control.hostCompacted(junk)
    control.hostCompacted({})
    await control.autoInstructions()
    assert.equal(typeof (await control.command(junk)), 'string')
    assert.equal(typeof (await control.command('now')), 'string')
  }
  control.close()
})

test('errors: a failed method is logged with its name', async () => {
  const h = fakeHost()
  const s = h.open({ head: () => { throw new Error('boom') } })
  s.control.step({ ...s.usage(), tokens: SIZE.huge })
  await settle()
  assert.deepEqual(h.log().map(({ result, where, reason, session }) => [result, where, reason, session]), [['error', 'step', 'boom', 's1']])
})
