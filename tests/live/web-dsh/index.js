// @ts-nocheck -- uses host APIs that hosts/hosts.d.ts leaves out
import { createInterface } from 'node:readline'

export const name = 'compact-wise-web'
export const inject = ['agents', 'sessionController', 'webStartup']

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

/** Stands in for the browser: calls the methods its requests end in. One line in, one line out. */
export function apply(ctx) {
  let sessionId
  const handle = {
    async create({ cwd }) {
      const made = await ctx.sessionController.create({ cwd })
      sessionId = made.sessionId
      return made
    },
    async prompt({ text }, id) {
      await ctx.sessionController.prompt({ sessionId, requestId: `e2e-${id}`, mode: 'queue', content: [{ type: 'text', text }] }, new AbortController().signal)
      await new Promise((resolve) => { setTimeout(resolve, 100) })
      await ctx.agents.get(sessionId).whenIdle()
    },
  }
  const lines = createInterface({ input: process.stdin })
  lines.on('line', async (line) => {
    const { id, method, params } = JSON.parse(line)
    try {
      say({ id, result: (await handle[method](params, id)) ?? null })
    } catch (error) {
      say({ id, error: String(error?.stack ?? error) })
    }
  })
  lines.on('close', () => process.exit(0))
  ctx.get('loader')?.await().then(() => say({ id: 0, result: 'ready' }))
}
