import test from 'node:test'
import { startDsh } from '../stubs/dsh-host.js'
import { startPi } from '../stubs/pi-host.js'
import { createWorld } from '../stubs/world.js'
import { scenarios } from './scenarios.js'
import { sessionScenarios } from './sessions.js'

/** @typedef {import('./scenarios.js').Driver} Driver */
/** @typedef {import('./sessions.js').SessionDriver} SessionDriver */
/** @typedef {import('../stubs/world.js').World} World */

const PROFILE = JSON.stringify({ byProject: { '/p': { p: 40_000, n: 3 } } })

/** @type {Record<string, (world: World, o: { subagent?: boolean }) => Promise<SessionDriver>>} */
const sessions = {
  async dsh(world, { subagent }) {
    await world.put('profile.json', PROFILE)
    const dsh = startDsh(world, { header: subagent ? { origin: 'subagent' } : {} })
    return { ...dsh, world, log: () => world.read('log.jsonl') }
  },
  async pi(world, { subagent }) {
    await world.put('profile.json', PROFILE)
    return { ...await startPi(world, { child: subagent }), world, log: () => world.read('log.jsonl') }
  },
}

for (const [id, open] of Object.entries(sessions)) {
  for (const s of sessionScenarios) {
    test(`${id}: ${s.name}`, async (t) => s.run(await open(await createWorld(t), s.options ?? {})))
  }
}

for (const s of scenarios.filter((x) => !x.needsTalk)) {
  test(`dsh: ${s.name}`, async (t) => {
    const world = await createWorld(t)
    const log = () => world.read('log.jsonl')
    /** @type {ReturnType<typeof startDsh> | undefined} */
    let dsh
    let rows = 0
    await s.run({
      id: 'dsh',
      log,
      // apply() is synchronous, so the line lands later.
      async start() {
        if (dsh) dsh.listen()
        else dsh = startDsh(world)
        rows += 1
        await world.until('the row', async () => (await log()).split('\n').length > rows)
      },
    })
  })
}

for (const s of scenarios.filter((x) => !x.needsTalk)) {
  test(`pi: ${s.name}`, async (t) => {
    const world = await createWorld(t)
    await s.run({ id: 'pi', start: async () => void await startPi(world), log: () => world.read('log.jsonl') })
  })
}