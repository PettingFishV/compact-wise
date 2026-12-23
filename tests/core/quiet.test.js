import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPACT, FINAL, MIN, PASSING, SIZE, WAIT, deferred, fakeHost, settle } from './fakes.js'

test('quiet: after 3 minutes the model is asked, and COMPACT compacts with its notes and no prompt', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(SIZE.large)
  await h.pass(3 * MIN - 1)
  assert.equal(s.asked.length, 0)
  await h.pass(1)
  assert.equal(s.asked.length, 1)
  const [request] = s.compacted
  assert.equal(request.kind, 'quiet')
  for (const part of ['keep port 8431', 'LAST ANSWER', 'Please build']) assert.ok(request.instructions?.includes(part), part)
  assert.equal(request.note, undefined)
  assert.deepEqual(s.submitted, [])
  assert.deepEqual(h.results(), ['judge:compact', 'quiet'])
  const [judge, quiet] = h.log()
  assert.deepEqual([judge.cost, judge.tokens, judge.pct], [COMPACT.usage, 150_000, 15])
  assert.deepEqual([quiet.before, quiet.after, quiet.trigger], [15, 4, 'quiet'])
  assert.deepEqual(s.notified, ['info: compacted 15% -> 4%'])
})

test('quiet: nothing is asked below the line, however long it stays idle', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(134_999)
  await h.pass(600 * MIN)
  assert.equal(s.asked.length, 0)
})

test('quiet: off by config, in a subagent, and where nobody can answer', async () => {
  for (const [config, over] of /** @type {const} */ ([[{ quietCompact: false }, {}], [{ enabled: false }, {}], [{}, { subagent: true }], [{}, { interactive: false }]])) {
    const h = fakeHost({ config })
    const s = h.open(over)
    await s.turn(SIZE.huge)
    await h.pass(60 * MIN)
    assert.deepEqual([s.asked.length, s.compacted.length], [0, 0], JSON.stringify([config, over]))
  }
})

test('quiet: quietAfterMin and the configured gain move it', async () => {
  const h = fakeHost({ config: { quietAfterMin: 1, quietGainK: 40 } })
  const s = h.open()
  await s.turn(SIZE.middle)
  await h.pass(MIN)
  assert.equal(s.asked.length, 1)
})

test('quiet: a prompt or a turn stops the timer', async () => {
  for (const act of /** @type {const} */ (['personPrompt', 'turnStart'])) {
    const h = fakeHost()
    const s = h.open()
    await s.turn(SIZE.large)
    await h.pass(2 * MIN)
    if (act === 'personPrompt') s.control.personPrompt('wait')
    else s.control.turnStart('other')
    await h.pass(60 * MIN)
    assert.equal(s.asked.length, 0, act)
  }
})

test('quiet: WAIT is asked again only after 10k more', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.answers = [WAIT]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  await s.turn(SIZE.large + 9_999)
  await h.pass(3 * MIN)
  assert.equal(s.asked.length, 1)
  await s.turn(SIZE.large + 10_000)
  await h.pass(3 * MIN)
  assert.equal(s.asked.length, 2)
  assert.equal(s.compacted.length, 0)
  assert.deepEqual(h.results(), ['judge:wait', 'judge:wait'])
  assert.equal(h.log()[0].reason, 'mid-debug')
})

test('quiet: an answer without a verdict waits for 10k more too', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.answers = [{ text: 'Hard to say.' }]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.equal(s.asked.length, 1)
  assert.equal(s.compacted.length, 0)
  assert.deepEqual(h.results(), ['judge:unclear'])
})

test('quiet: a question that fails compacts nothing, costs an unknown amount, and is asked after the next turn', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.answers = [undefined, new Error('offline'), WAIT]
  for (let i = 0; i < 3; i += 1) {
    await s.turn(SIZE.large)
    await h.pass(3 * MIN)
  }
  assert.deepEqual(h.log().map(({ result, reason, cost }) => [result, reason, cost]), [
    ['judge:failed', 'no answer', 'unknown'], ['judge:failed', 'offline', 'unknown'], ['judge:wait', 'mid-debug', 'unknown'],
  ])
  assert.equal(s.compacted.length, 0)
})

test('quiet: a question without an answer ends after 120 seconds', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.answers = [new Promise(() => {})]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  await h.pass(119_999)
  assert.equal(s.signals[0].aborted, false)
  await h.pass(1)
  assert.equal(s.signals[0].aborted, true)
  assert.deepEqual(h.log().map((row) => [row.result, row.reason]), [['judge:failed', 'timeout']])
  assert.equal(h.timers(), 0)
})

test('quiet: new activity aborts the question, and its stale answer does not count', async () => {
  const zero = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  const h = fakeHost()
  const s = h.open()
  const answer = deferred()
  s.world.answers = [answer.promise]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  await s.turn(SIZE.large)
  assert.equal(s.signals[0].aborted, true)
  answer.resolve({ ...COMPACT, usage: zero })
  await settle()
  assert.equal(s.compacted.length, 0)
  assert.deepEqual(h.log().map((row) => [row.result, row.cost]), [['judge:void', 'unknown']])
  assert.equal(h.timers(), 1, 'only the new quiet period')
})

test('quiet: zero usage of an aborted question is logged as unknown', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.answers = [{ text: '', usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } }]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.equal(h.log()[0].cost, 'unknown')
})

test('quiet: a passing failure is retried once after 30 seconds without asking again', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [PASSING]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  await h.pass(29_999)
  assert.equal(s.compacted.length, 1)
  await h.pass(1)
  assert.equal(s.compacted.length, 2)
  assert.ok(s.compacted[1].instructions?.includes('keep port 8431'))
  await h.pass(60 * MIN)
  assert.deepEqual([s.compacted.length, s.asked.length], [2, 1])
  assert.deepEqual(h.results(), ['judge:compact', 'quiet:failed', 'quiet:failed'])
  assert.deepEqual(s.control.personPrompt('hi'), [], 'no note about a compaction that failed')
})

test('quiet: a turn before the retry cancels it', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [PASSING, { ok: true, after: 40_000 }]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  s.control.turnStart('person')
  await h.pass(MIN)
  assert.equal(s.compacted.length, 1)
})

test('quiet: a prompt typed while it fails cancels the retry', async () => {
  const h = fakeHost()
  const s = h.open()
  const done = deferred()
  s.world.results = [done.promise]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  s.control.personPrompt('hi')
  done.resolve(PASSING)
  await h.pass(MIN)
  assert.equal(s.compacted.length, 1)
})

test('quiet: a final failure is remembered: no question at the same size', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [FINAL]
  await s.turn(SIZE.large)
  await h.pass(10 * MIN)
  await s.turn(SIZE.large)
  await h.pass(10 * MIN)
  assert.deepEqual([s.asked.length, s.compacted.length], [1, 1])
})

test('quiet: a compaction a person aborts is not retried', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [{ ok: false, retry: true, aborted: true, reason: 'aborted' }]
  await s.turn(SIZE.large)
  await h.pass(10 * MIN)
  assert.equal(s.compacted.length, 1)
})

test('quiet: the next prompt says so, once', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.match(s.control.personPrompt('hi')[0] ?? '', /was compacted since the last message.*HISTORY HINT/)
  assert.ok(!s.control.personPrompt('hi').some((line) => /compacted since/.test(line)))
  assert.deepEqual(s.submitted, [])
})

test('quiet: a prompt typed meanwhile claims no result, and is the only one told', async () => {
  for (const result of [{ ok: true, after: 40_000 }, FINAL]) {
    const h = fakeHost()
    const s = h.open()
    const done = deferred()
    s.world.results = [done.promise]
    await s.turn(SIZE.large)
    await h.pass(3 * MIN)
    const [line = ''] = s.control.personPrompt('hi')
    assert.match(line, /compaction was running.*If it succeeded.*HISTORY HINT/)
    assert.doesNotMatch(line, /was compacted/)
    done.resolve(result)
    await settle()
    assert.deepEqual(s.control.personPrompt('hi').filter((text) => /compact(ed|ion)/.test(text)), [])
  }
})

test('quiet: a prompt typed after the host reported the compaction hears that it ran', async () => {
  const h = fakeHost()
  const s = h.open()
  const done = deferred()
  s.world.results = [done.promise]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  s.control.hostCompacted({ after: 40_000 })
  assert.match(s.control.personPrompt('hi')[0] ?? '', /was compacted since the last message/)
  done.resolve({ ok: true, after: 40_000 })
  await settle()
  assert.ok(!s.control.personPrompt('hi').some((line) => /compacted since/.test(line)))
})

test('quiet: a summarizer without instructions gets the notes as a note for the next turn', async () => {
  const h = fakeHost({ caps: { instructions: false } })
  const s = h.open()
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  const [{ instructions, note }] = s.compacted
  assert.equal(instructions, undefined)
  assert.match(note ?? '', /compacted since the last message[^]*HISTORY HINT[^]*verbatim:\n```\nkeep port 8431/)
  assert.match(s.asked[0], /to yourself/)
  assert.ok(!s.control.personPrompt('hi').some((line) => /compacted since/.test(line)), 'not twice')
})

test('quiet: the last handoff rides along', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue({ standing_orders: ['NEVER FORCE PUSH'] })
  await h.pass(2_000)
  await s.turn(45_000)
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.match(s.compacted[1].instructions ?? '', /NEVER FORCE PUSH[^]*OPEN/)
  assert.match(s.control.personPrompt('hi')[0], /Last handoff: \/data\/handoff\//)
})

test('quiet: a turn end without a request since the compaction asks nothing', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [{ ok: true, unconfirmed: true }]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  // An Orca chat compacts through a command that has a turn of its own, and may still read large.
  s.control.turnStart('plugin')
  s.control.turnEnd({ aborted: false })
  await h.pass(60 * MIN)
  assert.equal(s.asked.length, 1)
})

test('quiet: failing reads of the conversation do not stop it', async () => {
  const h = fakeHost()
  const broken = async () => { throw new Error('no transcript') }
  const s = h.open({ userTexts: broken, lastAnswer: broken })
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.equal(s.compacted.length, 1)
  assert.deepEqual(h.log().filter((row) => row.result === 'error').map((row) => row.where), ['userTexts', 'lastAnswer'])
})

test('quiet: a context that shrank without a compaction may be asked about again, but not while small', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.answers = [WAIT]
  await s.turn(SIZE.huge)
  await h.pass(3 * MIN)
  await s.turn(SIZE.middle)
  await s.turn(SIZE.large)
  await h.pass(MIN)
  s.world.tokens = SIZE.middle
  await h.pass(2 * MIN)
  assert.equal(s.asked.length, 1, 'it shrank during the quiet period')
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.equal(s.asked.length, 2)
})

test('quiet: a compaction that never answers ends after 10 minutes and frees the session', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [new Promise(() => {}), { ok: true, after: 40_000 }]
  await s.turn(SIZE.large)
  await h.pass(13 * MIN)
  assert.deepEqual(h.results(), ['judge:compact', 'quiet:failed'])
  assert.equal((await s.queue()).ok, true)
})

test('quiet: a failed compaction does not take the note an earlier one owes', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  s.world.results = [FINAL]
  await s.control.command('now')
  assert.match(s.control.personPrompt('hi')[0] ?? '', /compacted since/)
})

test('quiet: where the notes tell of the compaction, a prompt typed meanwhile gets no line', async () => {
  const h = fakeHost({ caps: { instructions: false } })
  const s = h.open()
  const done = deferred()
  s.world.results = [done.promise]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.deepEqual(s.control.personPrompt('hi'), [])
  done.resolve({ ok: true, after: 40_000 })
  await settle()
  assert.ok(!s.control.personPrompt('hi').some((line) => /compact(ed|ion)/.test(line)))
})
