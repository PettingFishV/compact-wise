import assert from 'node:assert/strict'
import test from 'node:test'
import { writeLog } from '../../core/log.js'

/** @param {(path: string, line: string, rotateAt: number) => Promise<void>} append */
const host = (append) => ({ id: /** @type {const} */ ('pi'), now: () => 0, dataDir: '/data', files: { append } })

test('writeLog stamps time and host and appends to log.jsonl', async () => {
  /** @type {unknown[][]} */
  const calls = []
  assert.equal(await writeLog(host(async (...a) => void calls.push(a)), { result: 'loaded', n: 1 }), true)
  assert.deepEqual(calls, [['/data/log.jsonl', '{"ts":"1970-01-01T00:00:00.000Z","host":"pi","result":"loaded","n":1}', 2_000_000]])
})

test('writeLog reports a failed write instead of throwing', async () => {
  assert.equal(await writeLog(host(async () => { throw new Error('disk full') }), { result: 'loaded' }), false)
})
