import assert from 'node:assert/strict'
import test from 'node:test'
import { FINAL, MIN, PASSING, SIZE, deferred, fakeHost, settle } from './fakes.js'

const ARGS = { node: 'N', next_step: 'NEXT' }
const DRAFT = `Draft:\n${'every word stays. '.repeat(60)}END`

test('compact_now: compacts after the turn with the handoff, then resumes from it', async () => {
  const h = fakeHost()
  const s = h.open()
  const answer = await s.queue({ pending: [DRAFT], done: ['F1'] })
  assert.equal(answer.ok, true)
  const file = [...h.disk.keys()].find((path) => path.startsWith('/data/handoff/')) ?? ''
  assert.ok(answer.text.includes(file) && h.disk.get(file)?.includes(DRAFT))
  assert.equal(s.compacted.length, 0)
  await h.pass(1_500)
  assert.equal(h.timers(), 0)
  assert.equal(s.compacted.length, 1)
  const [{ kind, instructions, handoffFile }] = s.compacted
  assert.deepEqual([kind, handoffFile], ['handoff', file])
  assert.ok(instructions?.includes(DRAFT) && instructions.includes('NEXT'))
  assert.equal(s.submitted.length, 1)
  assert.match(s.submitted[0], /^\[compact-wise\] Context compacted \(15% -> 4%\)/)
  assert.ok(s.submitted[0].includes(DRAFT) && s.submitted[0].includes('HISTORY HINT'))
  assert.deepEqual(h.results(), ['queued', 'done', 'continued'])
  assert.equal(h.log()[0].file, file)
  assert.deepEqual(s.status.slice(-3), ['queued: compact queued: N', 'compacting: compacting', 'idle: measuring'])
  await h.pass(60 * MIN)
  assert.deepEqual([s.compacted.length, s.asked.length], [1, 0])
})

test('compact_now: a summarizer without instructions gets none, and the continuation carries more', async () => {
  const h = fakeHost({ caps: { instructions: false } })
  const s = h.open()
  await s.queue({ decisions: ['D1'], artifacts: ['A1'] })
  await h.pass(1_500)
  assert.equal(s.compacted[0].instructions, undefined)
  assert.match(s.submitted[0], /D1[^]*A1/)
})

test('compact_now: refused below the floor, in a subagent, when nobody can answer, and when off', async () => {
  const cases = /** @type {const} */ ([
    [{}, {}, 'denied:below-floor'], [{}, { subagent: true }, 'denied:inactive'],
    [{}, { interactive: false }, 'denied:inactive'], [{ enabled: false }, {}, 'denied:inactive'],
  ])
  for (const [config, over, result] of cases) {
    const h = fakeHost({ config })
    const s = h.open(over)
    const answer = await s.queue({}, SIZE.small)
    assert.equal(answer.ok, false)
    await h.pass(MIN)
    assert.equal(s.compacted.length, 0)
    assert.deepEqual(h.results(), [result])
  }
})

test('compact_now: missing fields are named, and an unknown size is refused', async () => {
  const h = fakeHost()
  const s = h.open({ usage: async () => undefined })
  assert.match((await s.control.compactNow({ objective: 'x' })).text, /node, next_step/)
  assert.equal((await s.control.compactNow(ARGS)).ok, false)
  assert.deepEqual(h.results(), ['denied:missing', 'denied:no-usage'])
})

test('compact_now: the last request stands in when the host cannot measure', async () => {
  for (const usage of [async () => undefined, async () => { throw new Error('no') }, async () => ({ tokens: 0, limit: 1, shownOf: 1 })]) {
    const s = fakeHost().open({ usage })
    assert.equal((await s.queue()).ok, true)
  }
})

test('compact_now: below the floor on request, a dialog decides where there is one', async () => {
  for (const [confirm, ok, result] of /** @type {const} */ ([
    [undefined, true, 'queued'], [async () => true, true, 'queued'], [async () => false, false, 'denied:declined'],
    [async () => { throw new Error('dismissed') }, false, 'denied:declined'],
  ])) {
    const h = fakeHost()
    const s = h.open({ confirm })
    assert.equal((await s.queue({ user_requested: true }, SIZE.small)).ok, ok)
    assert.deepEqual(h.results(), [result])
    if (ok) assert.equal(h.log()[0].early, true)
  }
})

test('compact_now: no dialog at or above the floor', async () => {
  let asked = 0
  const s = fakeHost().open({ confirm: async () => { asked += 1; return true } })
  assert.equal((await s.queue({ user_requested: true }, 100_000)).ok, true)
  assert.equal(asked, 0)
})

test('compact_now: Esc while the dialog is open queues nothing', async () => {
  const h = fakeHost()
  const reply = deferred()
  const s = h.open({ confirm: () => reply.promise })
  s.control.turnStart('person')
  const call = s.control.compactNow({ ...ARGS, user_requested: true })
  await settle()
  s.control.turnEnd({ aborted: true })
  reply.resolve(true)
  assert.equal((await call).ok, false)
  assert.deepEqual(h.results(), ['denied:interrupted'])
})

test('compact_now: a handoff that cannot be written queues nothing', async () => {
  const h = fakeHost()
  h.host.files.write = async () => { throw new Error('EPERM') }
  const s = h.open()
  assert.match((await s.queue()).text, /EPERM/)
  await h.pass(MIN)
  assert.equal(s.compacted.length, 0)
})

test('compact_now: a second call replaces the first', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(SIZE.large, { during: async () => {
    await s.control.compactNow({ ...ARGS, node: 'OLD' })
    await s.control.compactNow({ ...ARGS, node: 'NEW' })
  } })
  await h.pass(MIN)
  assert.equal(s.compacted.length, 1)
  assert.match(s.submitted[0], /NEW/)
  assert.deepEqual(h.results(), ['queued', 'replaced', 'queued', 'done', 'continued'])
})

test('compact_now: refused while a compaction runs', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [new Promise(() => {})]
  await s.turn(SIZE.large)
  await h.pass(3 * MIN)
  assert.equal((await s.control.compactNow(ARGS)).ok, false)
  assert.equal(h.results().at(-1), 'denied:busy')
})

test('compact_now: a passing failure is retried every 2 seconds, 5 times, then the task goes on', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [PASSING]
  await s.queue()
  await h.pass(1_500)
  assert.equal(s.compacted.length, 1)
  await h.pass(9_999)
  assert.deepEqual([s.compacted.length, s.submitted.length], [5, 0])
  await h.pass(1)
  assert.equal(s.compacted.length, 6)
  assert.equal(s.submitted.length, 1)
  assert.match(s.submitted[0], /did not run \(overloaded\)[^]*Next step: NEXT\nHandoff: \/data\/handoff\//)
  assert.deepEqual(h.results().slice(-2), ['failed', 'resumed'])
  assert.deepEqual(s.notified, ['warn: compaction not run: overloaded'])
  await h.pass(60 * MIN)
  assert.equal(s.compacted.length, 6)
})

test('compact_now: mail answered during the compaction may already have done the next step, so the text says not to repeat it', async () => {
  for (const [language, rule] of /** @type {const} */ ([['en', /already did the next step[^]*do not do it again/], ['zh', /\u{4e0d}\u{8981}\u{518d}\u{505a}\u{4e00}\u{6b21}/u]])) {
    const h = fakeHost({ config: { language } })
    const s = h.open()
    await s.queue()
    await h.pass(1_500)
    assert.match(s.submitted[0], rule)
  }
})

test('compact_now: a retry that works resumes as usual', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [PASSING, { ok: true, after: 40_000 }]
  await s.queue()
  await h.pass(3_500)
  assert.match(s.submitted[0], /Context compacted/)
  assert.deepEqual(h.results(), ['queued', 'retry', 'done', 'continued'])
})

test('compact_now: a final failure is not retried, and the task goes on', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [FINAL]
  await s.queue()
  await h.pass(1_500)
  assert.equal(s.compacted.length, 1)
  assert.match(s.submitted[0], /nothing to compact[^]*NEXT/)
})

test('compact_now: an adapter that throws counts as a passing failure', async () => {
  const h = fakeHost()
  const s = h.open({ compact: async () => { throw new Error('boom') } })
  await s.queue()
  await h.pass(MIN)
  assert.equal(h.results().filter((result) => result === 'retry').length, 5)
  assert.match(s.submitted[0], /boom/)
})

test('compact_now: a person who aborts it, or its turn, has the next word', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [{ ok: false, retry: true, aborted: true, reason: 'aborted' }]
  await s.queue()
  await h.pass(MIN)
  assert.deepEqual([s.compacted.length, s.submitted.length], [1, 0])

  await s.turn(SIZE.large, { aborted: true, during: () => s.control.compactNow(ARGS) })
  await h.pass(MIN)
  assert.deepEqual([s.compacted.length, s.submitted.length], [1, 0])
  assert.deepEqual(h.results(), ['queued', 'aborted', 'queued', 'aborted'])
})

test('compact_now: when the person speaks first it still compacts, and submits nothing', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue()
  await h.pass(1_000)
  await s.turn(SIZE.large)
  await h.pass(1_499)
  assert.equal(s.compacted.length, 0, 'it waits for the end of their turn')
  await h.pass(1)
  assert.equal(s.compacted.length, 1)
  assert.deepEqual(s.submitted, [])
  assert.match(s.control.personPrompt('hi')[0], /compacted since the last message.*handoff/)
})

test('compact_now: a failure after the person spoke is a note, not a prompt', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [FINAL]
  await s.queue()
  await s.turn(SIZE.large)
  await h.pass(1_500)
  assert.deepEqual(s.submitted, [])
  assert.match(s.control.lines()[0], /could not run \(nothing to compact\)/)
  assert.deepEqual(s.control.lines(), [])
})

test('compact_now: a turn that is not a person\'s delays it and does not take over', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue()
  s.control.turnStart('other')
  await h.pass(MIN)
  assert.equal(s.compacted.length, 0)
  s.control.turnEnd({ aborted: false })
  await h.pass(1_500)
  assert.deepEqual([s.compacted.length, s.submitted.length], [1, 1])
})

test('compact_now: a turn that takes the idle phase costs no retry', async () => {
  const h = fakeHost()
  const s = h.open()
  const first = deferred()
  s.world.results = [first.promise, PASSING]
  await s.queue()
  await h.pass(1_500)
  s.control.turnStart('other')
  first.resolve(PASSING)
  await h.pass(MIN)
  assert.equal(s.compacted.length, 1)
  s.control.turnEnd({ aborted: false })
  await h.pass(1_500 + 5 * 2_000)
  assert.equal(s.compacted.length, 7, 'one more try and all 5 retries')
})

test('compact_now: stale after more than 3 other tool calls', async () => {
  const h = fakeHost()
  const s = h.open()
  /** @type {string[][]} */
  let lines = []
  await s.turn(SIZE.large, { during: async () => {
    await s.control.compactNow(ARGS)
    lines = ['compact_now', 'Read', 'Read', 'Read', 'Read', 'Read'].map((name) => {
      s.control.toolResult(name)
      return s.control.lines()
    })
  } })
  assert.deepEqual(lines.map((l) => l.length), [0, 0, 0, 0, 1, 0])
  assert.match(lines[4][0], /expired/)
  await h.pass(2_000)
  assert.equal(s.compacted.length, 0)
  assert.deepEqual(h.results(), ['queued', 'stale'])
})

test('compact_now: a compaction by the host replaces it, and the task resumes', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue()
  s.world.tokens = 50_000
  s.control.hostCompacted({ before: SIZE.large, after: 50_000 })
  await h.pass(1_500)
  assert.equal(s.compacted.length, 0)
  assert.match(s.submitted[0], /15% -> 5%[^]*NEXT/)
  assert.deepEqual(h.results(), ['queued', 'host-compact', 'preempted', 'continued'])
})

test('compact_now: a smaller context alone, or a precompute, does not replace it', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue()
  s.world.tokens = 50_000
  s.control.hostCompacted({ precompute: true })
  await h.pass(1_500)
  assert.equal(s.compacted.length, 1)
})

test('compact_now: it stops a quiet period', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.turn(SIZE.large)
  await h.pass(MIN)
  await s.queue()
  await h.pass(60 * MIN)
  assert.deepEqual([s.asked.length, s.compacted.length], [0, 1])
})

test('compact_now: a compaction that never answers ends after 10 minutes, and the task goes on', async () => {
  const h = fakeHost()
  const s = h.open()
  s.world.results = [new Promise(() => {})]
  await s.queue()
  await h.pass(1_500 + 10 * MIN - 1)
  assert.deepEqual([s.compacted[0].signal.aborted, s.submitted.length], [false, 0])
  await h.pass(1)
  assert.equal(s.compacted[0].signal.aborted, true)
  assert.match(s.submitted[0], /did not run \(no answer\)[^]*NEXT/)
  assert.deepEqual([s.compacted.length, h.timers()], [1, 0])
})

test('compact_now: a compaction by the host that makes ours fail replaces it', async () => {
  const h = fakeHost()
  const s = h.open()
  const ours = deferred()
  s.world.results = [ours.promise]
  await s.queue()
  await h.pass(1_500)
  s.world.tokens = 50_000
  s.control.hostCompacted({ before: SIZE.large, after: 50_000 })
  ours.resolve(PASSING)
  await h.pass(MIN)
  assert.equal(s.compacted.length, 1)
  assert.match(s.submitted[0], /Context compacted \(15% -> 5%\)[^]*NEXT/)
  assert.deepEqual(h.results(), ['queued', 'host-compact', 'preempted', 'continued'])
})

test('compact_now: a compaction the host reports as a turn holds the queue, however long it takes', async () => {
  const h = fakeHost()
  const s = h.open()
  await s.queue()
  s.control.turnStart('other')
  await h.pass(5 * MIN)
  s.control.hostCompacted({ after: 50_000 })
  s.control.turnEnd({ aborted: false })
  await h.pass(1_500)
  assert.equal(s.compacted.length, 0)
  assert.match(s.submitted[0], /Context compacted[^]*NEXT/)
})

test('compact_now: what a person writes into the running turn does not stop the task, and has priority', async () => {
  for (const act of /** @type {const} */ (['personPrompt', 'turnStart'])) {
    for (const [result, head] of /** @type {const} */ ([[{ ok: true, after: 40_000 }, /Context compacted/], [FINAL, /did not run/]])) {
      const h = fakeHost()
      const s = h.open()
      s.world.results = [result]
      await s.turn(SIZE.large, { during: async () => {
        await s.control.compactNow(ARGS)
        if (act === 'personPrompt') s.control.personPrompt('and use tabs')
        else s.control.turnStart('person')
      } })
      await h.pass(1_500)
      assert.match(s.submitted[0] ?? '', head)
      assert.match(s.submitted[0], /follow the user/)
    }
  }
})

test('compact_now: when the work cannot be resumed the person is told, and their prompt brings it back', async () => {
  const h = fakeHost()
  const s = h.open({ submit: async () => { throw new Error('not idle') } })
  await s.queue()
  await h.pass(1_500)
  assert.match(s.notified.at(-1) ?? '', /warn: .*send any message/)
  assert.match(s.control.personPrompt('hi')[0], /Context compacted[^]*NEXT/)
})

test('compact_now: a host that is not free holds the prompt, and a person who comes first takes its place', async () => {
  for (const [by, results] of /** @type {const} */ ([['person', ['queued', 'done']], ['other', ['queued', 'done', 'continued']]])) {
    const h = fakeHost()
    const free = deferred()
    const s = h.open({ whenFree: () => free.promise })
    await s.queue()
    await h.pass(1_500)
    assert.deepEqual(h.results(), ['queued', 'done'])
    s.control.turnStart(by)
    // Into that turn: it goes on, so the work still resumes.
    s.control.personPrompt('and use tabs')
    s.control.turnEnd({ aborted: false })
    free.resolve(undefined)
    await settle()
    assert.deepEqual(h.results(), results)
    assert.equal(s.submitted.length, by === 'person' ? 0 : 1)
  }
})

test('compact_now: a person who comes before the held prompt hears what happened', async () => {
  for (const [result, line] of /** @type {const} */ ([[{ ok: true }, /compacted since the last message.*handoff/], [FINAL, /could not run \(nothing to compact\)/]])) {
    const h = fakeHost()
    const s = h.open({ whenFree: () => new Promise(() => {}) })
    s.world.results = [result]
    await s.queue()
    await h.pass(1_500)
    assert.match(s.control.personPrompt('hi')[0] ?? '', line)
    assert.deepEqual(s.control.personPrompt('hi').filter((text) => line.test(text)), [])
  }
})

test('compact_now: a held prompt ends with the session, and goes out when the host cannot tell', async () => {
  const h = fakeHost()
  const free = deferred()
  const s = h.open({ whenFree: () => free.promise })
  await s.queue()
  await h.pass(1_500)
  s.control.close()
  free.resolve(undefined)
  await settle()
  assert.deepEqual(s.submitted, [])

  const other = h.open({ whenFree: async () => { throw new Error('boom') } })
  await other.queue()
  await h.pass(1_500)
  assert.equal(other.submitted.length, 1)
})

test('compact_now: a session that cannot say where its history or head is still resumes', async () => {
  const h = fakeHost()
  const boom = () => { throw new Error('boom') }
  const s = h.open({ historyHint: boom })
  await s.queue()
  await h.pass(1_500)
  assert.match(s.submitted[0] ?? '', /Context compacted/)

  let isBroken = false
  const other = h.open({ head: () => (isBroken ? boom() : { chars: 160_000, kept: 20_000 }) })
  other.world.results = [FINAL]
  await other.queue()
  isBroken = true
  await h.pass(1_500)
  assert.match(other.submitted[0] ?? '', /did not run/)
})

test('compact_now: a prompt typed while it compacts says that one was running, once', async () => {
  const h = fakeHost()
  const s = h.open()
  const done = deferred()
  s.world.results = [done.promise]
  await s.queue()
  await h.pass(1_500)
  assert.match(s.control.personPrompt('hi')[0] ?? '', /compaction was running.*handoff/)
  done.resolve({ ok: true, after: 40_000 })
  await settle()
  assert.deepEqual(s.submitted, [])
  assert.ok(!s.control.personPrompt('hi').some((line) => /compact(ed|ion)/.test(line)))
})

test('compact_now: a prompt typed while it fails is not told that it ran, and the next one hears of the failure', async () => {
  const h = fakeHost()
  const s = h.open()
  const done = deferred()
  s.world.results = [done.promise]
  await s.queue()
  await h.pass(1_500)
  assert.ok(!s.control.personPrompt('hi').some((line) => /was compacted/.test(line)))
  done.resolve(FINAL)
  await settle()
  assert.match(s.control.personPrompt('hi')[0] ?? '', /could not run \(nothing to compact\)/)
})
