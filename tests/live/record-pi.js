// @ts-nocheck -- uses host APIs that hosts/hosts.d.ts leaves out
import fs from 'node:fs'

const record = (event) => fs.appendFileSync(process.env.RECORD_OUT, `${JSON.stringify({ at: Date.now(), event })}\n`)

/** The events the adapter relies on, as the host sends them. */
export default function recorder(pi) {
  for (const name of ['session_start', 'before_agent_start', 'agent_start', 'agent_end', 'agent_settled', 'session_before_compact', 'session_compact', 'session_shutdown']) {
    pi.on(name, () => { record(name) })
  }
  pi.on('input', (event) => { record(`input ${event.source}`) })
}
