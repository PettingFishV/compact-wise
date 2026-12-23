import { expect, test } from 'claude-code/testing'
import { resolveConfig } from '../../core/config.js'
import { createController } from '../../core/controller.js'

// Core's own tests run on Node. This one shows that Claude Code's mod runtime has what core needs.
test('core runs a quiet compaction in the mod runtime', async () => {
  const timers: (() => void)[] = []
  const log: string[] = []
  const compacted: { instructions?: string }[] = []
  const settle = async () => { for (let i = 0; i < 50; i += 1) await Promise.resolve() }
  const host = {
    id: 'claude', dataDir: '/data', now: () => 0,
    caps: { instructions: true, exactAfter: false, learnFromHostCompaction: true },
    after: (_ms: number, run: () => void) => { timers.push(run); return () => {} },
    files: { read: async () => undefined, write: async () => {}, update: async () => {}, append: async (_path: string, line: string) => void log.push(line) },
  }
  const usage = { tokens: 200_000, limit: 800_000, shownOf: 1_000_000, model: 'claude-opus-5-6' }
  const session = {
    id: 's', project: '/p', interactive: true, subagent: false,
    usage: async () => usage,
    userTexts: async () => ({ first: 'Please fix the build for me.', recent: ['Please fix the build for me.'] }),
    lastAnswer: async () => undefined,
    ask: async () => ({ text: 'COMPACT: done' }),
    compact: async (request: { instructions?: string }) => { compacted.push(request); return { ok: true, after: 40_000 } },
    submit: async () => {},
    historyHint: () => undefined,
  }
  const control = createController(host as never, resolveConfig({})).open(session as never)
  control.turnStart('person')
  control.step(usage)
  control.turnEnd({ aborted: false })
  await settle()
  timers.shift()?.()
  await settle()
  expect(compacted.length).toBe(1)
  expect(compacted[0].instructions ?? '').toContain('Chat: English')
  expect(log.map((line) => JSON.parse(line).result)).toEqual(['judge:compact', 'quiet'])
})
