/**
 * In-memory `$.fs` with versions, and HOME, for `claude plugin test`.
 * @param {(event: string, hook: (...args: any[]) => unknown) => void} on the test's `on`
 * @param {Record<string, string>} [env]
 */
export function memoryHost(on, env = {}) {
  // On Windows the engine resolves /home/u to D:\\home\\u.
  /** @param {string} path */
  const key = (path) => path.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/')
  /** @type {Map<string, { text: string, version: number }>} */
  const files = new Map()
  /** @type {{ beforeWrite?: (path: string) => string | void, beforeRename?: (path: string) => string | undefined }} each may return a refusal */
  const hooks = {}
  /**
   * @param {string} path
   * @param {string} text
   */
  const put = (path, text) => {
    const version = (files.get(path)?.version ?? 0) + 1
    files.set(path, { text, version })
    return version
  }
  /** @type {Record<string, string>} */
  const variables = { HOME: '/home/u', ...env }
  on('env.get', (_, e) => ({ value: variables[e.name] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: files.has(key(e.path)) }))
  on('fs.stat', (_, e) => {
    const file = files.get(key(e.path))
    if (!file) return { deny: 'ENOENT' }
    return { value: { kind: 'file', size: file.text.length, mtimeMs: 0, isLink: false, version: file.version } }
  })
  on('fs.read', (_, e) => (files.has(key(e.path)) ? { value: files.get(key(e.path))?.text } : { deny: 'ENOENT' }))
  on('fs.write', (_, e) => {
    const refusal = hooks.beforeWrite?.(key(e.path))
    if (refusal) {
      // A full disk leaves a part.
      put(key(e.path), '')
      return { deny: refusal }
    }
    const version = files.get(key(e.path))?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    const next = put(key(e.path), e.text)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: next } }
  })
  on('fs.rename', (_, e) => {
    const refusal = hooks.beforeRename?.(key(e.to))
    if (refusal) return { deny: refusal }
    put(key(e.to), files.get(key(e.from))?.text ?? '')
    files.delete(key(e.from))
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    files.delete(key(e.path))
    return { value: undefined }
  })
  return { files, hooks, put }
}
