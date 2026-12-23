import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULTS, resolveConfig } from '../../core/config.js'
import { compactTool } from '../../core/schema.js'
import { strings } from '../../core/strings.js'

test('config: a bad value keeps its default and is named; adapter keys and blanks are ignored', () => {
  assert.deepEqual(resolveConfig(undefined), { config: { ...DEFAULTS }, invalid: [] })
  const good = { enabled: false, quietCompact: false, quietAfterMin: 0.5, quietGainK: 140, steerGainK: 250 }
  assert.deepEqual(resolveConfig({ ...good, strategy: 'handoff', language: '' }), { config: { ...good, language: undefined }, invalid: [] })
  const bad = { enabled: 'yes', quietCompact: 1, quietAfterMin: 0, quietGainK: -5, steerGainK: Number.NaN, language: 'fr' }
  assert.deepEqual(resolveConfig(bad), { config: { ...DEFAULTS }, invalid: Object.keys(bad) })
  for (const junk of ['text', 7, null, []]) assert.deepEqual(resolveConfig(junk).config, { ...DEFAULTS })
})

test('config: a language tag counts by its first part', () => {
  const of = (/** @type {unknown} */ language) => resolveConfig({ language }).config.language
  assert.deepEqual(['zh', 'zh-CN', 'ZH_tw', 'en-US', 'zho', 'english'].map(of), ['zh', 'zh', 'zh', 'en', undefined, undefined])
})

test('tool: only node and next_step are required, and a disabled plugin declares no tool', () => {
  const tool = compactTool({ enabled: true, language: undefined })
  assert.deepEqual(tool?.parameters.required, ['node', 'next_step'])
  assert.match(JSON.stringify(tool), /leave it out when unsure/)
  assert.equal(compactTool({ enabled: false, language: 'zh' }), undefined)
  assert.match(compactTool({ enabled: true, language: 'zh' })?.description ?? '', /\p{Script=Han}/u)
})

test('tool: every property has a description, and lists hold strings', () => {
  for (const [name, p] of Object.entries(compactTool({ enabled: true, language: 'en' })?.parameters.properties ?? {})) {
    assert.ok(p.description.length > 10, name)
    if (p.type === 'array') assert.deepEqual(/** @type {any} */ (p).items, { type: 'string' }, name)
  }
})

test('strings: both languages have the same keys, and none is empty', () => {
  /** @param {object} table @param {string} [at] @returns {string[]} */
  const keys = (table, at = '') => Object.entries(table).flatMap(([key, v]) =>
    typeof v === 'object' ? keys(v, `${at}${key}.`) : [`${at}${key}:${typeof v}:${v === ''}`])
  assert.deepEqual(keys(strings('zh')), keys(strings('en')))
  assert.ok(keys(strings('en')).every((key) => key.endsWith(':false')))
  assert.equal(strings(undefined), strings('en'))
})
