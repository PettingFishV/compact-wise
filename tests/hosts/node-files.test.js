import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { nodeFiles } from '../../hosts/node-files.js'

/** @param {import('node:test').TestContext} t */
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'compact-wise-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}

test('a missing file reads as undefined, another error is thrown', async (t) => {
  const dir = await temp(t)
  assert.equal(await nodeFiles.read(join(dir, 'none')), undefined)
  await assert.rejects(nodeFiles.read(dir))
})

test('write makes the directories and leaves no temporary file', async (t) => {
  const dir = await temp(t)
  await nodeFiles.write(join(dir, 'a', 'b.json'), 'one')
  await nodeFiles.write(join(dir, 'a', 'b.json'), 'two')
  assert.equal(await nodeFiles.read(join(dir, 'a', 'b.json')), 'two')
  assert.deepEqual(await readdir(join(dir, 'a')), ['b.json'])
})

test('a failed write throws and cleans up', async (t) => {
  const dir = await temp(t)
  // A directory cannot be replaced by a file.
  await mkdir(join(dir, 'taken', 'x'), { recursive: true })
  await assert.rejects(nodeFiles.write(join(dir, 'taken'), 'text'))
  assert.deepEqual(await readdir(dir), ['taken'])
})

test('on Windows a write waits for a reader to let go', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = await temp(t)
  const path = join(dir, 'p.json')
  await writeFile(path, 'old')
  // Node opens files so that they can be renamed over; other programs do not.
  const reader = promisify(execFile)('powershell', ['-NoProfile', '-Command',
    `$f = [IO.File]::Open('${path}', 'Open', 'Read', 'Read'); [IO.File]::WriteAllText('${path}.open', ''); while (![IO.Directory]::GetFiles('${dir}', '*.tmp')) { }; [Threading.Thread]::Sleep(120); $f.Close()`])
  while (!(await stat(`${path}.open`).catch(() => undefined))) await delay(1)
  await nodeFiles.write(path, 'new')
  await reader
  assert.equal(await readFile(path, 'utf8'), 'new')
})

test('updates from several processes are all kept', async (t) => {
  const path = join(await temp(t), 'n.json')
  const script = `import { nodeFiles } from ${JSON.stringify(new URL('../../hosts/node-files.js', import.meta.url).href)}
for (let i = 0; i < 10; i += 1) await nodeFiles.update(process.argv[1], (old) => String(Number(old ?? 0) + 1))`
  await Promise.all([1, 2, 3].map(() => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, path])))
  assert.equal(await readFile(path, 'utf8'), '30')
})

test('the lock of a dead process is taken over; a fresh one is respected', async (t) => {
  const path = join(await temp(t), 'n.json')
  await mkdir(`${path}.lock`)
  const old = new Date(Date.now() - 60_000)
  await utimes(`${path}.lock`, old, old)
  await nodeFiles.update(path, () => 'taken')
  assert.equal(await readFile(path, 'utf8'), 'taken')

  await mkdir(`${path}.lock`)
  // On a busy machine the tries can last until a lock made just now counts as old.
  const later = new Date(Date.now() + 60_000)
  await utimes(`${path}.lock`, later, later)
  await assert.rejects(nodeFiles.update(path, () => 'stolen'), /is held/)
  assert.equal(await readFile(path, 'utf8'), 'taken')
})

test('a dead lock that cannot be removed yet is waited for', async (t) => {
  const path = join(await temp(t), 'n.json')
  const old = new Date(Date.now() - 60_000)
  await mkdir(`${path}.lock`)
  await writeFile(join(`${path}.lock`, 'in the way'), '')
  await utimes(`${path}.lock`, old, old)
  const taken = nodeFiles.update(path, () => 'taken')
  await Promise.all([taken, delay(500).then(async () => {
    await rm(join(`${path}.lock`, 'in the way'))
    // The update may already have removed the lock.
    await utimes(`${path}.lock`, old, old).catch((error) => { if (error.code !== 'ENOENT') throw error })
  })])
  assert.equal(await readFile(path, 'utf8'), 'taken')
})

test('a change that throws releases the lock', async (t) => {
  const path = join(await temp(t), 'n.json')
  await assert.rejects(nodeFiles.update(path, () => { throw new Error('bad') }), /bad/)
  await nodeFiles.update(path, () => 'good')
  assert.equal(await readFile(path, 'utf8'), 'good')
})

test('a log past the size moves to .1, replacing the older one', async (t) => {
  const dir = await temp(t)
  const path = join(dir, 'log.jsonl')
  await writeFile(join(dir, 'log.1.jsonl'), 'oldest\n')
  await nodeFiles.append(path, 'first', 5)
  await nodeFiles.append(path, 'second', 5)
  assert.equal(await readFile(path, 'utf8'), 'second\n')
  assert.equal(await readFile(join(dir, 'log.1.jsonl'), 'utf8'), 'first\n')
  assert.deepEqual((await readdir(dir)).sort(), ['log.1.jsonl', 'log.jsonl'])
})
