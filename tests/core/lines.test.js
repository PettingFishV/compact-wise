import assert from 'node:assert/strict'
import test from 'node:test'
import { gainScale, linesFor, steerDue } from '../../core/lines.js'

const NONE = { quietGainK: undefined, steerGainK: undefined }
const FAR = 10_000_000

test('lines: P + 35k / 70k / 130k at the reference ratio and for an unknown model', () => {
  const want = { p: 40_000, floor: 75_000, quiet: 110_000, steer: 170_000 }
  assert.deepEqual(linesFor(40_000, { limit: FAR, price: { cacheRead: 0.2, input: 4 } }, NONE), want)
  assert.deepEqual(linesFor(40_000, { limit: FAR, model: 'some-new-model' }, NONE), want)
  assert.deepEqual(linesFor(40_000, { limit: FAR }, NONE), want)
})

test('lines: the default gains move with 1 / sqrt(ratio), between 0.5 and 1.5', () => {
  const scale = (/** @type {number} */ ratio) => gainScale({ price: { cacheRead: ratio, input: 1 } })
  assert.ok(Math.abs(scale(0.1) - Math.SQRT1_2) < 1e-9)
  assert.ok(Math.abs(scale(0.025) - Math.SQRT2) < 1e-9)
  assert.equal(scale(0.005), 1.5)
  assert.equal(scale(0.9), 0.5)
  const { quiet, steer } = linesFor(0, { limit: FAR, price: { cacheRead: 0.02, input: 1 } }, NONE)
  assert.deepEqual([quiet, steer], [105_000, 195_000])
})

test('lines: the price of the host comes first, then the table, then 1', () => {
  const model = 'deepseek-flash'
  assert.equal(gainScale({ model, price: { cacheRead: 0.05, input: 1 } }), 1)
  assert.equal(gainScale({ model }), 1.5)
  for (const price of [{ cacheRead: 0, input: 0 }, { cacheRead: 0, input: 1 }, { cacheRead: Number.NaN, input: 1 }]) {
    assert.equal(gainScale({ model, price }), 1.5, JSON.stringify(price))
    assert.equal(gainScale({ price }), 1, JSON.stringify(price))
  }
})

test('lines: the table finds a model behind prefixes, dots and suffixes, and nothing else', () => {
  const scaled = [
    'anthropic/claude-haiku-5.5', 'us.anthropic.claude-haiku-5-5-v1:0', 'claude-haiku-5-5[1m]', 'Claude-Haiku-5-5-20261001',
  ]
  for (const model of scaled) assert.ok(gainScale({ model }) < 0.75, model)
  for (const model of ['claude-haiku-5-50', 'myclaude-haiku-5-5', 'claude-haiku-5', '']) assert.equal(gainScale({ model }), 1, model)
  const flash = gainScale({ model: 'nano/deepseek-v4.1-flash-1214-uncensored:thinking' })
  assert.ok(flash < 1, 'the longer id is not taken for its prefix')
})

test('lines: quiet and steer stay under 0.8 x the host limit, never below P + 25k', () => {
  assert.deepEqual(linesFor(40_000, { limit: 150_000 }, NONE), { p: 40_000, floor: 75_000, quiet: 110_000, steer: 120_000 })
  assert.deepEqual(linesFor(40_000, { limit: 60_000 }, NONE), { p: 40_000, floor: 65_000, quiet: 65_000, steer: 65_000 })
})

test('lines: they stay below a price jump whenever P + 25k does, also with a host price', () => {
  const haiku = { limit: 180_000, model: 'claude-haiku-5-5', price: { cacheRead: 0.01, input: 0.1 } }
  for (let p = 10_000; p < 75_000; p += 5_000) {
    const { quiet, steer } = linesFor(p, haiku, NONE)
    assert.ok(quiet < 100_000 && steer < 100_000, `P ${p}`)
  }
  assert.equal(linesFor(90_000, haiku, NONE).steer, 115_000)
  for (const model of ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']) {
    assert.ok(linesFor(180_000, { limit: 900_000, model }, NONE).steer < 272_000, model)
  }
})

test('lines: a configured gain is taken as it is, under the same caps', () => {
  const cheap = { limit: FAR, model: 'deepseek-flash' }
  const own = { quietGainK: 140, steerGainK: 250 }
  assert.deepEqual(linesFor(20_000, cheap, own), { p: 20_000, floor: 55_000, quiet: 160_000, steer: 270_000 })
  assert.equal(linesFor(20_000, { limit: 200_000 }, own).steer, 160_000)
})

test('lines: a steer line repeats after 5% of the limit', () => {
  assert.equal(steerDue(170_000, undefined, 200_000), true)
  assert.equal(steerDue(179_999, 170_000, 200_000), false)
  assert.equal(steerDue(180_000, 170_000, 200_000), true)
})
