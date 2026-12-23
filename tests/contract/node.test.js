import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../../hosts/dsh/index.js'
import evercontext from '../../hosts/pi/index.js'
import { scenarios } from './scenarios.js'

/** @typedef {import('./scenarios.js').Driver} Driver */

/** @type {Record<string, (dir: string) => Driver>} */
const drivers = {
  dsh: (dir) => {
    let lines = 0
    const log = () => readFile(join(dir, 'log.jsonl'), 'utf8').catch(() => '')
    return {
      id: 'dsh',
      // apply() is synchronous, so the line lands later.
      async start() {
        apply({}, { dataDir: dir })
        lines += 1
        for (let i = 0; i < 200 && (await log()).split('\n').length <= lines; i += 1) await new Promise((r) => setTimeout(r, 10))
      },
      log,
    }
  },
  pi: (dir) => ({
    id: 'pi',
    async start() {
      process.env.PI_CODING_AGENT_DIR = dir
      /** @type {Record<string, (event: unknown, ctx: unknown) => unknown>} */
      const handlers = {}
      evercontext({ on: (event, handler) => { handlers[event] = handler } })
      await handlers.session_start({}, {})
    },
    log: () => readFile(join(dir, 'evercontext', 'log.jsonl'), 'utf8'),
  }),
}

for (const [id, driver] of Object.entries(drivers)) {
  for (const s of scenarios) {
    test(`${id}: ${s.name}`, async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'evercontext-'))
      t.after(() => rm(dir, { recursive: true, force: true }))
      const d = driver(dir)
      if (s.needsTalk && !d.talk) return t.skip('the adapter does not run turns yet')
      await s.run(d)
    })
  }
}
