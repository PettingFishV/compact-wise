// @ts-nocheck -- uses host APIs that hosts/hosts.d.ts leaves out
import fs from 'node:fs'

export const name = 'compact-wise-record'
export const inject = ['agents']

const record = (event) => fs.appendFileSync(process.env.RECORD_OUT, `${JSON.stringify({ at: Date.now(), event })}\n`)

/** The events the adapter relies on, as the host sends them. */
export function apply(ctx) {
  for (const what of ['inserted', 'claimed', 'discarded']) {
    ctx.on(`agent/inbox/${what}`, ({ message }) => record(`inbox/${what} ${message.source?.kind}`))
  }
  ctx.on('agent/status', (payload) => record(`agent/status ${payload.status}`))
  ctx.on('session/event', (_session, { type, data }) => {
    if (type === 'turn/end') record(`${type} ${data.reason?.kind}`)
    else if (type === 'user/message') record(`${type} ${data.source?.kind}`)
    else if (type === 'compaction/end') record(`${type} ${data.error ? 'error' : 'ok'}`)
    else if (/^(turn|compaction)\/start$/.test(type)) record(type)
  })
}
