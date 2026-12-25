import assert from 'node:assert/strict'
import test from 'node:test'
import { releaseNotes, sections } from '../../scripts/release-notes.js'

const LOG = '# Changelog\n\n## 1.1.0-rc.1\n\n- new\n\n### Detail\n\n- more\n\n## 1.0.0\n\n- old\n\n## 0.9.0\n'

test('releaseNotes returns the section of the tag and nothing of the next one', () => {
  assert.equal(releaseNotes('v1.1.0-rc.1', '1.1.0-rc.1', LOG), '- new\n\n### Detail\n\n- more')
  assert.equal(releaseNotes('v1.0.0', '1.0.0', LOG), '- old')
})

test('releaseNotes refuses a tag of another version, and a version without notes', () => {
  assert.throws(() => releaseNotes('v1.1.0', '1.1.0-rc.1', LOG), /does not match/)
  assert.throws(() => releaseNotes('1.0.0', '1.0.0', LOG), /does not match/)
  assert.throws(() => releaseNotes('v2.0.0', '2.0.0', LOG), /no notes/)
  assert.throws(() => releaseNotes('v0.9.0', '0.9.0', LOG), /no notes/)
})

test('releaseNotes makes relative links absolute', () => {
  assert.equal(releaseNotes('v1.0.0', '1.0.0', '## 1.0.0\n[a](./docs/a.md) [b](https://b.c)'), '[a](https://github.com/PettingFishV/compact-wise/blob/v1.0.0/docs/a.md) [b](https://b.c)')
})

test('sections lists the versions, newest first', () => {
  assert.deepEqual(sections(LOG).map((s) => s.version), ['1.1.0-rc.1', '1.0.0', '0.9.0'])
})
