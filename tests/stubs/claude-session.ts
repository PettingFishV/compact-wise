export const LOG = '/home/u/.claude/evercontext/log.jsonl'

export const start = async ($: { session: { start: (e: never) => Promise<unknown> } }) => {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as never)
}
