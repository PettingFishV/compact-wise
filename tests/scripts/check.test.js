import assert from 'node:assert/strict'
import test from 'node:test'
import { changelogVersion, impureCore, lockMismatch, nonAscii, versionMismatch } from '../../scripts/check.js'

test('versionMismatch wants one version everywhere', () => {
  assert.deepEqual(versionMismatch({ a: '1.0.0', b: '1.0.0' }), [])
  assert.equal(versionMismatch({ a: '1.0.0', b: '1.0.1' }).length, 1)
  assert.equal(versionMismatch({ a: undefined, b: undefined }).length, 1)
})

test('changelogVersion skips changes that are not released', () => {
  assert.equal(changelogVersion('# Changelog\n\n## Unreleased\n\n- a\n\n## 1.0.1\n\n- b\n\n## 1.0.0\n'), '1.0.1')
  assert.equal(changelogVersion('# Changelog\n\n## 1.0.1\n'), '1.0.1')
  assert.equal(changelogVersion('# Changelog\n\n## Unreleased\n'), undefined)
})

test('lockMismatch wants the dependencies of package.json in the lock, in any order', () => {
  const manifest = { devDependencies: { a: '1' }, peerDependencies: { b: '2', c: '3' } }
  /** @param {object} root */
  const lock = (root) => ({ packages: { '': root } })
  assert.deepEqual(lockMismatch(manifest, lock({ devDependencies: { a: '1' }, peerDependencies: { c: '3', b: '2' } })), [])
  assert.deepEqual(lockMismatch(manifest, lock({ devDependencies: { a: '1' }, peerDependencies: { b: '2' } })), ['package-lock.json: peerDependencies differ from package.json'])
  assert.equal(lockMismatch(manifest, lock({ devDependencies: { a: '2' }, peerDependencies: { b: '2', c: '3' } })).length, 1)
})

test('impureCore refuses host modules, files outside core and host globals', () => {
  const bad = [
    "import fs from 'node:fs'", "import 'fs'", "import { x } from '../hosts/node-files.js'", "await import('node:os')",
    'const e = process.env', 'Buffer.from(x)', 'setTimeout(run, 5)',
    "export { x } from 'node:path'", 'clearInterval(timer)', 'globalThis.x', 'AbortSignal.timeout(5)', 'const now = Date.now()', 'const now = new Date()',
  ]
  for (const line of bad) assert.equal(impureCore('core/a.js', line).length, 1, line)
  const good = ["import { x } from './log.js'", '// process.env is off limits', '/* Buffer */ const a = 1', 'const p = host.process', 'new Date(host.now())']
  for (const line of good) assert.deepEqual(impureCore('core/a.js', line), [], line)
  assert.match(impureCore('core/a.js', '/*\n*/\nBuffer')[0], /core\/a\.js:3:/)
})

test('nonAscii names the line', () => {
  assert.deepEqual(nonAscii('a.js', `ok\n${String.fromCodePoint(0x4e2d)}`), ['a.js:2: non-ASCII'])
})
