// @ts-nocheck -- uses host APIs that hosts/hosts.d.ts leaves out
import fs from 'node:fs'

export const name = 'compact-wise-probe'
export const inject = ['agents']

const record = (row) => fs.appendFileSync(process.env.PROBE_OUT, `${JSON.stringify(row)}\n`)

export function apply(ctx) {
  for (const id of ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-compaction']) {
    import(id).then((m) => record({ import: id, exports: Object.keys(m).length }), (error) => record({ import: id, error: error.code ?? String(error) }))
  }
  ctx.on('agent/status', (...args) => record({ event: 'agent/status', args: args.map((a) => ({ keys: Object.keys(a), status: a.status })) }))
  ctx.on('session/event', (session, event) => {
    record({ event: 'session/event', type: event.type, ...(event.type === 'turn/end' ? { data: event.data } : {}) })
    // The call the web client's stop request ends in (dsh-api-session-controller).
    if (event.type === 'turn/start' && process.env.PROBE_CANCEL) {
      setTimeout(() => ctx.agents.get(session.id).cancel({ kind: 'user' }, { keepInbox: true }), 1500)
    }
  })
}
