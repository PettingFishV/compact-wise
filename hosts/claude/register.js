import { writeLog } from '../../core/log.js'

const APPEND_TRIES = 5

/** @type {import('claude-code').Register} */
export const register = (on) => {
  on('session.start', async ($, e, next) => {
    const home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE'))
    const now = await $.clock.now()
    await writeLog(
      {
        id: 'claude',
        now: () => now,
        dataDir: `${home}/.claude/evercontext`,
        files: { append: (path, line) => append($, path, line) },
      },
      { result: 'loaded' },
    )
    return next(e)
  })
}

/**
 * $.fs has no append. `ifVersion` makes the read-modify-write safe against other sessions.
 * @param {import('claude-code').Dollar} $
 * @param {string} path
 * @param {string} line
 */
async function append($, path, line) {
  for (let i = 0; i < APPEND_TRIES; i += 1) {
    const found = await $.fs.exists(path)
    // Stat before read: a change in between then fails the condition.
    const ifVersion = found ? (await $.fs.stat(path)).version : 0
    if (ifVersion === undefined) throw new Error(`${path} has no version`)
    const old = found ? await $.fs.read(path) : ''
    const { isSet } = await $.fs.write(path, `${old}${line}\n`, { ifVersion })
    if (isSet) return
  }
  throw new Error(`${path} kept changing`)
}
