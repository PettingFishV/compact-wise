import assert from 'node:assert/strict'
import test from 'node:test'
import { strings } from '../../core/strings.js'

test('a size nobody told is left out', () => {
  const [en, zh] = [strings('en'), strings('zh')]
  assert.deepEqual([en.toastDone(22, 4), en.toastDone(22, undefined), en.toastDone(undefined, undefined)], ['compacted 22% -> 4%', 'compacted from 22%', 'compacted'])
  for (const t of [en, zh]) assert.doesNotMatch(t.toastDone(22, undefined) + t.compacted(22, undefined, 'F') + t.toastDone(undefined, undefined), /\?|->|undefined/)
})

for (const lang of /** @type {const} */ (['en', 'zh'])) {
  test(`${lang}: the texts adapters add are complete`, () => {
    const t = strings(lang)
    assert.notEqual(t.yes, t.no)
    assert.match(t.history('/tmp/transcript.jsonl'), /\/tmp\/transcript\.jsonl/)
    assert.ok(t.stopReason && t.command.description)
  })
}
