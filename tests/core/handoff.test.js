import assert from 'node:assert/strict'
import test from 'node:test'
import { continuationText, fenced, handoffPath, normalizeHandoff, renderHandoff } from '../../core/handoff.js'
import { handoffInstructions, quietInstructions } from '../../core/instructions.js'
import { judgeQuestion, parseVerdict } from '../../core/judge.js'

const DRAFT = `Draft to Dana:\n${'All of this text has to survive. '.repeat(100)}THE END`

/** @param {Record<string, unknown>} [args] */
const handoff = (args) => normalizeHandoff({ node: 'plan done', next_step: 'write core', ...args }).handoff
const NO_CONTEXT = { lang: undefined, recent: [], file: '/d/h.md' }
/** @param {string} text @param {string[]} parts */
const inOrder = (text, parts) => {
  const at = parts.map((part) => text.indexOf(part))
  assert.ok(at.every((i, n) => i > (at[n - 1] ?? -1)), `${parts} at ${at} in:\n${text}`)
}

test('handoff: only node and next_step can be missing', () => {
  assert.deepEqual(normalizeHandoff({ node: ' ', objective: 'x' }).missing, ['node', 'next_step'])
  for (const junk of [undefined, null, 'text', 4]) assert.deepEqual(normalizeHandoff(junk).missing, ['node', 'next_step'])
  assert.deepEqual(normalizeHandoff({ node: 'a', next_step: 'b' }).missing, [])
})

test('handoff: lists may be arrays, JSON or lines, and no item is lost', () => {
  assert.deepEqual(handoff({ pending: [' a ', '', null, 7, { q: 1 }] }).pending, ['a', '7', '{"q":1}'])
  assert.deepEqual(handoff({ pending: '["a","b"]' }).pending, ['a', 'b'])
  assert.deepEqual(handoff({ pending: 'a\n\n b ' }).pending, ['a', 'b'])
  assert.deepEqual(handoff({ pending: '42' }).pending, ['42'])
  assert.deepEqual(handoff({ pending: 7 }).pending, [])
  assert.deepEqual(handoff({ pending: { q: 'A or B?' } }).pending, ['{"q":"A or B?"}'])
  assert.deepEqual(handoff({ pending: '{"q":"A or B?"}' }).pending, ['{"q":"A or B?"}'])
})

test('handoff: language may be JSON or partial, and a malformed one counts as absent', () => {
  assert.deepEqual(handoff({ language: { chat: ' Chinese ' } }).language, { chat: 'Chinese', outputs: [] })
  assert.deepEqual(handoff({ language: '{"outputs":["code: English"]}' }).language, { chat: '', outputs: ['code: English'] })
  for (const bad of ['Chinese', 'null', 5, [], { chat: 3, outputs: 4 }]) {
    assert.deepEqual(handoff({ language: bad }).language, { chat: '', outputs: [] }, JSON.stringify(bad))
  }
})

test('handoff: the file has every section, pending before done, and skips the empty ones', () => {
  const full = handoff({
    objective: 'O1', standing_orders: ['S1'], decisions: ['D1'], artifacts: ['A1'], pending: ['P1'], done: ['F1'],
    lessons: ['L1'], drop: ['X1'], language: { chat: 'Chinese', outputs: [] },
  })
  const text = renderHandoff(full, { lang: undefined, intent: 'I1', recent: ['R1', 'R2'] })
  inOrder(text, ['plan done', 'Chat: Chinese', 'O1', 'I1', 'S1', 'D1', 'A1', 'P1', 'F1', 'write core', 'L1', 'X1', 'R1', 'R2'])
  const bare = renderHandoff(handoff(), { lang: undefined, recent: [] })
  assert.equal(bare, '# Handoff: plan done\n\n## Next step\n\nwrite core\n')
})

test('handoff: the first request is not repeated among the recent messages, and a fence holds any text', () => {
  const text = renderHandoff(handoff(), { lang: undefined, intent: 'R1', recent: ['R1'] })
  assert.equal(text.split('R1').length, 2)
  assert.equal(fenced('a ```` b'), '`````\na ```` b\n`````')
})

test('handoff: the path has the time and an ASCII name', () => {
  assert.equal(handoffPath('/d', 0, 'Plan done -> start!'), '/d/handoff/1970-01-01T00-00-00-000Z-plan-done-start.md')
  assert.equal(handoffPath('/d', 0, '\u{8ba1}\u{5212}'), '/d/handoff/1970-01-01T00-00-00-000Z-handoff.md')
})

test('continuation: marker first, language rules, next step, and pending items whole', () => {
  const h = handoff({ pending: [DRAFT, ...Array(40).fill('job')], standing_orders: ['S1'], language: { chat: 'Chinese' } })
  const text = continuationText(h, { lang: undefined, before: 62, after: 18.5, file: '/d/h.md', history: 'grep it', full: false })
  assert.ok(text.startsWith('[compact-wise] Context compacted (62% -> 18.5%). Handoff: /d/h.md'))
  inOrder(text, ['Chat: Chinese', 'plan done', 'write core', 'S1', DRAFT, 'grep it'])
  assert.equal(text.split('- job').length, 41)
})

test('continuation: decisions and artifacts only when the summarizer saw no instructions, the long lists cut', () => {
  const h = handoff({ decisions: Array(13).fill('D1'), artifacts: Array(18).fill('A1') })
  const o = { lang: undefined, before: 62, file: '/d/h.md' }
  const text = continuationText(h, { ...o, full: true })
  assert.deepEqual([text.split('D1').length - 1, text.split('A1').length - 1], [12, 16])
  inOrder(text, ['compacted (from 62%)', '(1 more', '(2 more'])
  assert.doesNotMatch(continuationText(h, { ...o, full: false }), /D1|A1/)
})

test('instructions: short input is kept whole, with the language order and the file', () => {
  const h = handoff({ done: ['F1'], language: { chat: 'Chinese' } })
  const text = handoffInstructions(h, { ...NO_CONTEXT, intent: 'I1', recent: ['R1'] })
  inOrder(text, ['Copy exactly', 'in this language: Chinese', 'I1', 'F1', 'write core', 'R1', '/d/h.md'])
  assert.doesNotMatch(handoffInstructions(handoff(), NO_CONTEXT), /this language|Language rules/)
})

test('instructions: over the cap, parts go in a fixed order', () => {
  const part = (/** @type {string} */ name, length = 1_200) => `${name} ${'x'.repeat(length)}`
  const parts = { done: [part('F1')], drop: [part('X1')], lessons: [part('L1')], decisions: [part('D1'), part('D2')], artifacts: [part('A1'), part('A2')] }
  const order = ['F1', 'R1', 'R2', 'X1', 'L1', 'I1', 'D2', 'D1', 'A2', 'A1']
  let gone = 0
  for (let size = 100; size <= 14_000; size += 100) {
    const text = handoffInstructions(handoff({ ...parts, pending: [part('P1', size)], standing_orders: ['S1'] }), {
      ...NO_CONTEXT, intent: part('I1'), recent: [part('R1'), part('R2')],
    })
    const missing = order.map((name) => !text.includes(`${name} x`))
    const count = missing.filter(Boolean).length
    assert.deepEqual(missing, order.map((_, i) => i < count), `size ${size}`)
    assert.ok(count >= gone)
    gone = count
    if (count < order.length) assert.ok(text.length <= 8_000, `size ${size}: ${text.length}`)
    assert.ok(text.includes(part('P1', size)) && text.includes('S1') && text.includes('write core'))
  }
  assert.equal(gone, order.length)
})

test('instructions: quiet ones carry every part; user messages go first, then the request, pending never', () => {
  const previous = handoff({ standing_orders: ['S1'], pending: ['P1'] })
  const o = { lang: undefined, rules: { chat: 'Chinese', outputs: [] }, notes: 'N1', answer: 'LAST1', previous, intent: 'I1', recent: ['R1'] }
  inOrder(quietInstructions(o), ['no handoff', 'this language: Chinese', 'Chat: Chinese', 'N1', 'LAST1', 'Carried over', 'S1', 'P1', 'I1', 'R1'])

  const long = 'y'.repeat(1_400)
  const recent = ['R1', 'R2', 'R3', 'R4', 'R5'].map((r) => r + long)
  const cut = quietInstructions({ ...o, intent: `I1${long}`, recent })
  assert.ok(cut.length <= 8_000 && !cut.includes('R1y') && cut.includes('R5y') && cut.includes('I1y'))
  const pending = [DRAFT, DRAFT, DRAFT]
  const full = quietInstructions({ ...o, previous: handoff({ pending }), intent: 'I1', recent })
  assert.equal(full.split(DRAFT).length, 4)
  assert.doesNotMatch(full, /R5y|I1/)
  assert.doesNotMatch(quietInstructions({ lang: undefined, rules: { chat: '', outputs: [] }, recent: [] }), /##|Carried|Language/)
})

test('instructions: one message keeps 1,500 characters, the last answer its last 3,000', () => {
  const recent = [`${'m'.repeat(1_500)}TOO LONG`]
  for (const text of [handoffInstructions(handoff(), { ...NO_CONTEXT, recent }), quietInstructions({ lang: undefined, rules: { chat: '', outputs: [] }, recent })]) {
    assert.ok(text.includes(`${'m'.repeat(1_500)}\n[...]`) && !text.includes('TOO LONG'))
  }
  const answer = `OLD${'a'.repeat(2_999)}?`
  const text = quietInstructions({ lang: undefined, rules: { chat: '', outputs: [] }, answer, recent: [] })
  assert.ok(text.includes(`[...]\n${'a'.repeat(2_999)}?`) && !text.includes('OLD'))
})

test('judge: the first line decides; notes are the rest, capped', () => {
  assert.deepEqual(parseVerdict('COMPACT: done\r\nnext: ship\r\n'), { compact: true, reason: 'done', notes: 'next: ship' })
  assert.deepEqual(parseVerdict('**WAIT**: mid-debug'), { compact: false, reason: 'mid-debug', notes: '' })
  assert.equal(parseVerdict('COMPACT\u{ff1a}\u{505a}\u{5b8c}\u{4e86}')?.reason, '\u{505a}\u{5b8c}\u{4e86}')
  for (const text of ['', 'I think COMPACT', 'COMPACTED: x', 'compact: x', 'Sure.\nCOMPACT: x']) assert.equal(parseVerdict(text), undefined, text)
  assert.equal(parseVerdict(`COMPACT: x\n${'n'.repeat(3_000)}`)?.notes.length, 2_500)
})

test('judge: the question says who reads the notes, and how much of a tool result they see', () => {
  const caps = { instructions: true, exactAfter: false, learnFromHostCompaction: true }
  const claude = judgeQuestion(undefined, caps)
  assert.match(claude, /for the summarizer/)
  assert.doesNotMatch(claude, /to yourself|first \d+ characters/)
  assert.match(judgeQuestion(undefined, { ...caps, toolResultChars: 2_000 }), /first 2000 characters/)
  assert.match(judgeQuestion(undefined, { ...caps, instructions: false }), /to yourself/)
})
