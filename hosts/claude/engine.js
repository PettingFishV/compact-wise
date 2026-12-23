/** @typedef {import('claude-code').Dollar} Dollar */

/**
 * `$` for code that outlives a hook. The host refuses a module that stores `$` itself: it reads each
 * call from the source, spelled `$.noun.verb(...)`.
 * @param {Dollar} $
 * @returns {Omit<Dollar, 'env' | 'tool' | 'command'> & { command: Pick<Dollar['command'], 'run'> }}
 */
export function engineOf($) {
  return {
    clock: { sleep: (ms) => $.clock.sleep(ms), after: (ms, run) => $.clock.after(ms, run) },
    fs: {
      exists: (path) => $.fs.exists(path),
      stat: (path) => $.fs.stat(path),
      read: (path) => $.fs.read(path),
      write: /** @type {Dollar['fs']['write']} */ ((/** @type {string} */ path, /** @type {string} */ data, /** @type {any} */ options) => (options ? $.fs.write(path, data, options) : $.fs.write(path, data))),
      rename: (from, to) => $.fs.rename(from, to),
      remove: (path) => $.fs.remove(path),
    },
    session: {
      id: () => $.session.id(),
      root: () => $.session.root(),
      model: () => $.session.model(),
      info: () => $.session.info(),
      messages: () => $.session.messages(),
      usage: (args) => (args ? $.session.usage(args) : $.session.usage()),
      compact: (args) => $.session.compact(args),
    },
    model: { fork: (request, options) => $.model.fork(request, options) },
    prompt: { submit: (args) => $.prompt.submit(args) },
    command: { run: (args) => $.command.run(args) },
    ui: {
      ask: (question, options) => $.ui.ask(question, options),
      status: (text) => $.ui.status(text),
      toast: (text, options) => (options ? $.ui.toast(text, options) : $.ui.toast(text)),
    },
  }
}
