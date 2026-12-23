import { expect, test } from 'claude-code/testing'
import { LOG, start } from '../stubs/claude-session'
import { memoryHost } from '../stubs/claude-fs.js'

test('append keeps a line another session writes in between', async ($, on) => {
  const { files, hooks, put } = memoryHost(on as never)
  hooks.beforeWrite = () => {
    hooks.beforeWrite = undefined
    put(LOG, '{"other":1}\n')
  }
  await start($)
  const lines = (files.get(LOG)?.text ?? '').trim().split('\n')
  expect(lines.length).toBe(2)
  expect(lines[0]).toBe('{"other":1}')
})

test('a log that keeps changing does not stop the session', async ($, on) => {
  const { hooks, put } = memoryHost(on as never)
  let writes = 0
  hooks.beforeWrite = () => {
    writes += 1
    put(LOG, 'x')
  }
  await start($)
  expect(writes).toBe(5)
})
