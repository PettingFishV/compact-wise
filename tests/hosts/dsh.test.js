import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../../hosts/dsh/index.js'

test('without dataDir the log goes under DSH_HOME', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'evercontext-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  process.env.DSH_HOME = dir
  apply({})
  const file = join(dir, 'evercontext', 'log.jsonl')
  let text = ''
  for (let i = 0; i < 200 && text === ''; i += 1) {
    await new Promise((r) => setTimeout(r, 10))
    text = await readFile(file, 'utf8').catch(() => '')
  }
  assert.equal(JSON.parse(text).host, 'dsh')
})
