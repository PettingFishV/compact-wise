import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** Waits before each new try of a rename that a reader blocks on Windows: a virus scanner can take a while. */
const RENAME_WAITS_MS = [10, 20, 40, 80, 160]
const LOCK_TRIES = 80
const LOCK_WAIT_MS = 25
/** A holder needs milliseconds; one this old died. */
const LOCK_STALE_MS = 5_000

/** @param {unknown} error */
const codeOf = (error) => /** @type {NodeJS.ErrnoException} */ (error)?.code
/** @param {unknown} error */
const isBlocked = (error) => ['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(error) ?? '')

/** @param {string} from @param {string} to */
async function replace(from, to) {
  for (const wait of [...RENAME_WAITS_MS, undefined]) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (wait === undefined || !isBlocked(error)) throw error
      await delay(wait)
    }
  }
}

/** @param {string} path */
async function read(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return undefined
    throw error
  }
}

/** @param {string} path @param {string} text */
async function write(path, text) {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, text, 'utf8')
    await replace(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

/** Several host processes share a data directory. @template T @param {string} path @param {() => Promise<T>} run @returns {Promise<T>} */
async function locked(path, run) {
  const lock = `${path}.lock`
  await mkdir(dirname(path), { recursive: true })
  for (let tries = 1; ; tries += 1) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      // Windows answers EPERM while the last holder's directory is being removed.
      if (codeOf(error) !== 'EEXIST' && !isBlocked(error)) throw error
      if (tries === LOCK_TRIES) throw new Error(`${lock} is held`, { cause: error })
      const made = await stat(lock).then((s) => s.mtimeMs, () => undefined)
      const isStale = made !== undefined && Date.now() - made > LOCK_STALE_MS
      // On Windows another program can hold the directory for a moment.
      if (!isStale || !(await rmdir(lock).then(() => true, () => false))) await delay(LOCK_WAIT_MS)
    }
  }
  try {
    return await run()
  } finally {
    await rmdir(lock).catch(() => undefined)
  }
}

/** @type {import('../core/types.d.ts').Files} */
export const nodeFiles = {
  read,
  write,
  update: (path, change) => locked(path, async () => write(path, change(await read(path)))),

  async append(path, line, rotateAt) {
    await mkdir(dirname(path), { recursive: true })
    const isOverdue = async () => (await stat(path).then((s) => s.size, () => 0)) > rotateAt
    if (await isOverdue()) {
      const ext = extname(path)
      await locked(path, async () => {
        // Another process may have moved it meanwhile.
        if (await isOverdue()) await replace(path, `${path.slice(0, path.length - ext.length)}.1${ext}`)
      }).catch(() => undefined) // The line matters more than the size.
    }
    await appendFile(path, `${line}\n`, 'utf8')
  },
}
