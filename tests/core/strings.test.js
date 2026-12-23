import assert from 'node:assert/strict'
import test from 'node:test'
import { strings } from '../../core/strings.js'

for (const lang of /** @type {const} */ (['en', 'zh'])) {
  test(`${lang}: the texts adapters add are complete`, () => {
    const t = strings(lang)
    assert.notEqual(t.yes, t.no)
    assert.match(t.history('/tmp/transcript.jsonl'), /\/tmp\/transcript\.jsonl/)
    assert.ok(t.stopReason && t.command.description)
  })
}
