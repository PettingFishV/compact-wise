import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { createWorld } from './world.js'

const realTimeout = setTimeout

test('the cleanup of a world settles when a file lands during it', async (t) => {
  /** @type {() => Promise<void>} */
  let cleanUp = async () => {}
  const world = await createWorld(/** @type {any} */ ({ mock: t.mock, after: (/** @type {typeof cleanUp} */ run) => { cleanUp = run } }))
  await world.put('log.jsonl', '')
  // The write that lands after the directory was emptied: `rm` lists it, unlinks what it saw, then removes it.
  const { rmdir } = fs
  let calls = 0
  t.mock.method(fs, 'rmdir', (/** @type {any[]} */ ...args) => {
    calls += 1
    if (calls === 2) fs.writeFileSync(join(world.dir, 'late.json'), '')
    return Reflect.apply(rmdir, fs, args)
  })
  syncBuiltinESMExports()
  const ended = await Promise.race([
    cleanUp().then(() => 'settled'),
    new Promise((resolve) => { realTimeout(resolve, 5_000, 'hung').unref() }),
  ])
  assert.ok(calls > 1, 'nothing landed during the cleanup')
  assert.equal(ended, 'settled')
  assert.equal(fs.existsSync(world.dir), false)
})
