import assert from 'node:assert/strict'
import test from 'node:test'
import { addSample, baselineOf, guessP, learnP, parseProfile, pickP } from '../../core/learn.js'

/** @param {number[]} samples */
const after = (...samples) => samples.reduce((/** @type {ReturnType<typeof learnP> | undefined} */ est, x) => learnP(est, x), undefined)

test('learn: the first sample seeds, later ones move the estimate by 0.3', () => {
  assert.deepEqual(after(50_000), { p: 50_000, n: 1 })
  assert.deepEqual(after(50_000, 60_000), { p: 53_000, n: 2 })
})

test('learn: an outlier moves it by 0.1, and three on one side start over', () => {
  assert.deepEqual(after(50_000, 100_000), { p: 55_000, n: 2, out: { dir: 1, samples: [100_000] } })
  assert.deepEqual(after(50_000, 100_000, 110_000, 120_000), { p: 110_000, n: 3 })
})

test('learn: a normal sample or a change of side ends the run of outliers', () => {
  assert.equal(after(50_000, 100_000, 56_000)?.out, undefined)
  assert.deepEqual(after(50_000, 100_000, 10_000)?.out, { dir: -1, samples: [10_000] })
})

test('learn: this session, then the project, then all projects, then the guess', () => {
  const profile = { byProject: { a: { p: 1, n: 3 }, b: { p: 2, n: 2 } }, global: { p: 3, n: 3 } }
  assert.equal(pickP(profile, 'a', 9, 7), 9)
  assert.equal(pickP(profile, 'a', undefined, 7), 1)
  assert.equal(pickP(profile, 'b', undefined, 7), 3)
  assert.equal(pickP({ byProject: {}, global: { p: 3, n: 2 } }, 'b', undefined, 7), 7)
})

test('learn: the guess uses the head of the prompt, else the first request, else a constant', () => {
  assert.equal(guessP({ chars: 80_000, kept: 20_000 }, 30_000), 45_000)
  assert.equal(guessP(undefined, 30_000), 55_000)
  assert.equal(guessP(undefined, undefined), 90_000)
})

test('learn: a first request that is large or late is no baseline', () => {
  assert.equal(baselineOf({ tokens: 40_000 }), 40_000)
  assert.equal(baselineOf({ tokens: 40_000, messages: 3 }), 40_000)
  assert.equal(baselineOf({ tokens: 40_000, messages: 4 }), undefined)
  assert.equal(baselineOf({ tokens: 150_001 }), undefined)
})

test('learn: a corrupt profile reads as empty, a damaged part as absent', () => {
  for (const text of [undefined, '', '{', 'null', '7', '{"byProject":3}']) {
    const profile = parseProfile(text)
    assert.deepEqual([Object.keys(profile.byProject), profile.global], [[], undefined], text)
  }
  const mixed = parseProfile(JSON.stringify({
    byProject: { ok: { p: 5, n: 1 }, zero: { p: 0, n: 1 }, text: { p: '5', n: 1 }, none: null },
    global: { p: 5, n: 2, out: { dir: 1, samples: ['x'] } },
  }))
  assert.deepEqual({ ...mixed.byProject }, { ok: { p: 5, n: 1 } })
  assert.deepEqual(mixed.global, { p: 5, n: 2 })
})

test('learn: a project may be called __proto__ or constructor', () => {
  for (const name of ['__proto__', 'constructor']) {
    const profile = parseProfile(undefined)
    addSample(profile, name, 50_000)
    const again = parseProfile(JSON.stringify(profile))
    assert.deepEqual(again.byProject[name], { p: 50_000, n: 1 }, name)
  }
  assert.equal(/** @type {any} */ ({}).p, undefined)
})
