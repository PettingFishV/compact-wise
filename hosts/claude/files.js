/** @typedef {ReturnType<typeof import('./engine.js').engineOf>} Engine */

const RENAME_TRIES = 10
/** Conditional writes lose to other sessions now and then; the waits grow, so many writers still get through. */
const UPDATE_TRIES = 12
const WAIT_STEP_MS = 10
/** What Windows answers while another process has the file open. */
const IN_USE = /\b(?:EPERM|EACCES|EBUSY)\b/

let writes = 0

/** In UTF-8, as the limits count it; this runtime need not have a TextEncoder. @param {string} text */
function bytesOf(text) {
  let bytes = text.length
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    // Two for each half of a surrogate pair.
    if (code > 0x7f) bytes += code > 0x7ff && (code < 0xd800 || code > 0xdfff) ? 2 : 1
  }
  return bytes
}

/**
 * core's Files on `$.fs`, which has no append and no lock.
 * @param {() => Engine} engine
 * @returns {import('../../core/types.d.ts').Files}
 */
export function claudeFiles(engine) {
  /** @param {string} path */
  const read = async (path) => ((await engine().fs.exists(path)) ? engine().fs.read(path) : undefined)
  /** @param {number} tries */
  const wait = (tries) => engine().clock.sleep(WAIT_STEP_MS * tries)

  /** @param {string} path @param {string} text */
  async function write(path, text) {
    writes += 1
    const temporary = `${path}.${Date.now().toString(36)}-${writes}.tmp`
    try {
      await engine().fs.write(temporary, text)
      return await moved(temporary, path)
    } catch (error) {
      await engine().fs.remove(temporary).catch(() => {})
      throw error
    }
  }

  /** @param {string} from @param {string} to */
  async function moved(from, to) {
    for (let tries = 1; ; tries += 1) {
      try {
        return await engine().fs.rename(from, to)
      } catch (error) {
        if (tries === RENAME_TRIES || !IN_USE.test(String(error))) throw error
        await wait(tries)
      }
    }
  }

  /** @param {string} path @param {(old: string | undefined) => string | Promise<string>} change */
  async function update(path, change) {
    for (let tries = 1; tries <= UPDATE_TRIES; tries += 1) {
      if (tries > 1) await wait(tries)
      try {
        // Stat before read: a change in between then fails the condition.
        const ifVersion = (await engine().fs.exists(path)) ? (await engine().fs.stat(path)).version : 0
        if (ifVersion === undefined) throw new Error(`${path} has no version`)
        const old = ifVersion === 0 ? undefined : await engine().fs.read(path)
        if ((await engine().fs.write(path, await change(old), { ifVersion })).isSet) return
      } catch (error) {
        if (tries === UPDATE_TRIES || !IN_USE.test(String(error))) throw error
      }
    }
    throw new Error(`${path} kept changing`)
  }

  return {
    read,
    write,
    update,
    append: (path, line, rotateAt) => update(path, async (old = '') => {
      if (bytesOf(old) <= rotateAt) return `${old}${line}\n`
      // Copied, not moved: when two sessions rotate at once, the condition stops the second.
      const isMoved = await write(path.replace(/(\.\w+)$/, '.1$1'), old).then(() => true, () => false)
      // The line matters more than the size.
      return isMoved ? `${line}\n` : `${old}${line}\n`
    }),
  }
}
