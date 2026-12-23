// What every scripted host shares: a clock that moves only when told, a data directory, and the record of what the adapter did.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const realTimeout = setTimeout
/** @param {number} ms */
const realDelay = (ms) => new Promise((resolve) => { realTimeout(resolve, ms) })

/** `maxRetries` of `rm` waits on the mocked setTimeout, so it would never settle. @param {string} dir */
async function remove(dir) {
  for (let tries = 1; ; tries += 1) {
    try {
      return await rm(dir, { recursive: true, force: true })
    } catch (error) {
      if (tries === 50) throw error
      await realDelay(20)
    }
  }
}

/** What a compaction of the scripted host does. @typedef {{ after: number } | 'nothing' | 'overloaded' | 'stopped' | 'timeout' | 'vetoed'} Outcome */

export const COMPACT = 'COMPACT: all done\nkeep port 8431'
export const WAIT = 'WAIT: mid-debug'

/** @param {import('node:test').TestContext} t */
export async function createWorld(t) {
  const dir = await mkdtemp(join(tmpdir(), 'compact-wise-'))
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 1) })
  t.after(async () => {
    // A row still on its way would make the directory come back.
    await realDelay(20)
    await remove(dir)
  })
  /** @template T @param {T[]} list the last one repeats @returns {T} */
  const next = (list) => (list.length > 1 ? /** @type {T} */ (list.shift()) : list[0])
  return {
    dir,
    tokens: 60_000,
    /** Answers to the quiet question. @type {(string | Error)[]} */
    answers: [COMPACT],
    /** @type {(Outcome | Promise<Outcome>)[]} */
    outcomes: [{ after: 40_000 }],
    /** @type {string[]} */ asked: [],
    /** The size before each. @type {number[]} */ compacted: [],
    /** Prompts the adapter sent. @type {string[]} */ submitted: [],
    nextAnswer() {
      const answer = next(this.answers)
      if (answer instanceof Error) throw answer
      return answer
    },
    nextOutcome() {
      return next(this.outcomes)
    },

    /** Moves the clock, with time for file work before and after. @param {number} ms */
    async pass(ms) {
      await realDelay(20)
      t.mock.timers.tick(ms)
      await realDelay(20)
    },
    /** @param {string} what @param {() => unknown} check */
    async until(what, check) {
      for (let i = 0; i < 500; i += 1) {
        if (await check()) return
        await realDelay(10)
      }
      throw new Error(`never happened: ${what}`)
    },
    /** @param {string} path under the data directory @param {string} text */
    async put(path, text) {
      await mkdir(dirname(join(dir, path)), { recursive: true })
      await writeFile(join(dir, path), text)
    },
    /** @param {string} path */
    read: (path) => readFile(join(dir, path), 'utf8').catch(() => ''),
  }
}
/** @typedef {Awaited<ReturnType<typeof createWorld>>} World */
