// @ts-nocheck -- uses host APIs that hosts/hosts.d.ts leaves out
const rows = []
let last = Promise.resolve()

const short = (text) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').slice(0, 160) : text)

/** One line per event, in the order they were raised. */
function note($, event, data = {}) {
  rows.push(JSON.stringify({ at: Date.now(), event, ...data }))
  last = last.then(async () => {
    const dir = await $.env.get('PROBE_DIR')
    await $.fs.write(`${dir}/events.jsonl`, `${rows.join('\n')}\n`)
  }).catch(() => {})
}

export const register = (on) => {
  on('session.start', async ($, e, next) => {
    note($, 'session.start', { isInteractive: e.isInteractive })
    return next(e)
  })
  on('session.end', async ($, e, next) => {
    note($, 'session.end', { reason: e.reason })
    return next(e)
  })
  on('session.stop', async ($, e, next) => {
    note($, 'session.stop', { input: short(JSON.stringify(e)) })
    return next(e)
  })
  on('prompt.submit', async ($, e, next) => {
    note($, 'prompt.submit', { origin: e.origin?.kind, inTurn: e.turnId !== undefined, command: e.command?.name, text: short(e.text) })
    const result = await next(e)
    note($, 'prompt.submit:done', { drop: result.drop })
    return result
  })
  on('turn.start', async ($, e, next) => {
    note($, 'turn.start', { agent: e.agentId, text: short(e.text) })
    return next(e)
  })
  on('turn.step', async function* step($, e, next) {
    note($, 'turn.step', { agent: e.agentId, index: e.index, messages: e.messageCount })
    return yield* next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const rowsNow = await $.session.messages()
    note($, 'turn.complete', { aborted: e.isAborted, reason: e.reason, rows: rowsNow.map((row) => `${row.role}: ${short(row.text)}`) })
    return next(e)
  })
  on('tool.call', async ($, e, next) => {
    note($, 'tool.call', { tool: e.tool })
    return next(e)
  })
  on('session.compact', async ($, e, next) => {
    note($, 'session.compact', { trigger: e.trigger, instructions: short(e.instructions) })
    try {
      const result = await next(e)
      note($, 'session.compact:done', { skip: result.skip, before: result.tokensBefore, after: result.tokensAfter })
      return result
    } catch (error) {
      note($, 'session.compact:threw', { error: String(error) })
      throw error
    }
  })
  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    note($, 'classic.Stop', { block: result.block })
    return result
  })
}
