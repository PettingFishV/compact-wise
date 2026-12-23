/**
 * In-memory `$.fs` with versions, HOME and a clock, for `claude plugin test`.
 * @param {(event: string, hook: (...args: any[]) => unknown) => void} on the test's `on`
 */
export function memoryHost(on) {
  // On Windows the engine resolves /home/u to D:\\home\\u.
  /** @param {string} path */
  const key = (path) => path.replace(/^[A-Za-z]:/, '').replaceAll('\\', '/')
  /** @type {Map<string, { text: string, version: number }>} */
  const files = new Map()
  /** @type {{ beforeWrite?: () => void }} */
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
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/u' : undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.exists', (_, e) => ({ value: files.has(key(e.path)) }))
  on('fs.stat', (_, e) => {
    const file = files.get(key(e.path))
    if (!file) return { deny: 'ENOENT' }
    return { value: { kind: 'file', size: file.text.length, mtimeMs: 0, isLink: false, version: file.version } }
  })
  on('fs.read', (_, e) => (files.has(key(e.path)) ? { value: files.get(key(e.path))?.text } : { deny: 'ENOENT' }))
  on('fs.write', (_, e) => {
    hooks.beforeWrite?.()
    const version = files.get(key(e.path))?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) return { value: { isSet: false, version } }
    const next = put(key(e.path), e.text)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: next } }
  })
  return { files, hooks, put }
}
