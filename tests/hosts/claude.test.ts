import { expect, test } from 'claude-code/testing'
import { DATA, LOG, claudeEngine } from '../stubs/claude-engine'

const ORCA = { isInteractive: false, env: { ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: 'x' } }
const QUIET_MS = 3 * 60_000
/** Longer than any retry of a queued compaction. */
const QUEUE_MS = 30_000
/** Above the quiet line, and above the steer line, once a turn of 40k was seen. */
const LARGE = 180_000
const HUGE = 300_000
const HANDOFF = { node: 'NODE', next_step: 'NEXT STEP' }
const CHINESE = '\u{8bf7}\u{628a}\u{8fd9}\u{4e2a}\u{6d4b}\u{8bd5}\u{4fee}\u{597d}'
const IS_CHINESE = /\p{Script=Han}/u

type Engine = ReturnType<typeof claudeEngine>

async function turn({ talk }: Engine, tokens: number, text = 'go on') {
  await talk.prompt(text)
  await talk.step(tokens)
  await talk.end()
}

/** A session after one small turn. */
async function begin($: any, on: any, options?: Parameters<typeof claudeEngine>[2]) {
  const engine = claudeEngine($, on, options)
  await engine.start()
  await turn(engine, 40_000, 'fix the build')
  return engine
}

/** A running turn with compact_now queued. */
async function queue({ talk }: Engine) {
  await talk.prompt('go on')
  await talk.step(LARGE)
  return talk.compactNow(HANDOFF)
}

// Files

test('append keeps a line another session writes in between', async ($, on) => {
  const { files, hooks, put, start } = claudeEngine($, on)
  hooks.beforeWrite = () => {
    hooks.beforeWrite = undefined
    put(LOG, '{"other":1}\n')
  }
  await start()
  const lines = (files.get(LOG)?.text ?? '').trim().split('\n')
  expect(lines.length).toBe(2)
  expect(lines[0]).toBe('{"other":1}')
})

test('a log that keeps changing does not stop the session', async ($, on) => {
  const { hooks, put, start } = claudeEngine($, on)
  let writes = 0
  hooks.beforeWrite = () => {
    writes += 1
    put(LOG, 'x')
  }
  await start()
  expect(writes).toBe(12)
})

test('a full log moves to log.1.jsonl', async ($, on) => {
  const { files, put, start, results } = claudeEngine($, on)
  const old = 'x'.repeat(6_000_000)
  put(LOG, old)
  await start()
  expect(files.get(`${DATA}/log.1.jsonl`)?.text.length).toBe(old.length)
  expect(await results()).toEqual(['loaded'])
})

test('the size of the log is counted in bytes, as on the other hosts', async ($, on) => {
  const { files, put, start, results } = claudeEngine($, on)
  const old = '\u{8bf7}'.repeat(700_000)
  put(LOG, old)
  await start()
  expect(files.get(`${DATA}/log.1.jsonl`)?.text.length).toBe(old.length)
  expect(await results()).toEqual(['loaded'])
})

test('a full log that cannot be moved still gets the line', async ($, on) => {
  const { files, hooks, put, start } = claudeEngine($, on)
  put(LOG, `${'x'.repeat(2_100_000)}\n`)
  hooks.beforeRename = (path) => (path.endsWith('log.1.jsonl') ? 'EPERM: operation not permitted, rename' : undefined)
  await start()
  expect(files.get(LOG)?.text).toContain('x\n{"ts"')
  expect(files.get(`${DATA}/log.1.jsonl`)).toBeUndefined()
})

test('a write waits for a reader that has the file open', async ($, on) => {
  const engine = await begin($, on)
  const { files, hooks, talk } = engine
  let refusals = 0
  hooks.beforeRename = (path) => (path.endsWith('intent.md') && ++refusals <= 3 ? 'EPERM: operation not permitted, rename' : undefined)
  await turn(engine, LARGE)
  await talk.wait(QUIET_MS)
  await talk.wait(1_000)
  expect(refusals).toBe(4)
  expect(files.get(`${DATA}/s1/intent.md`)?.text).toBe('fix the build')
})

test('a write that fails leaves no temporary file, and the compaction goes on', async ($, on) => {
  const engine = await begin($, on)
  const { files, hooks, talk } = engine
  hooks.beforeRename = (path) => (path.endsWith('intent.md') ? 'ENOSPC: no space left on device' : undefined)
  await turn(engine, LARGE)
  await talk.wait(QUIET_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect([...files.keys()].filter((path) => path.endsWith('.tmp'))).toEqual([])
})

test('a temporary file that could not be written whole is removed', async ($, on) => {
  const engine = await begin($, on)
  const { files, hooks, talk } = engine
  hooks.beforeWrite = (path) => (path.endsWith('.tmp') ? 'ENOSPC: no space left on device' : undefined)
  await turn(engine, LARGE)
  await talk.wait(QUIET_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect([...files.keys()].filter((path) => path.endsWith('.tmp'))).toEqual([])
})

// What a person typed

test('the first request survives two compactions, without pasted text and reminders', async ($, on) => {
  const engine = claudeEngine($, on)
  const { start, talk } = engine
  await start()
  await turn(engine, 40_000, 'FIRST REQUEST <pasted_content id="7f">PASTED</pasted_content id="7f"><system-reminder>REMINDER</system-reminder>')
  for (const count of [1, 2]) {
    await turn(engine, 40_000)
    await turn(engine, LARGE)
    await talk.wait(QUIET_MS)
    expect(talk.seen.summaries.length).toBe(count)
    expect(talk.seen.summaries[count - 1]).toContain('FIRST REQUEST')
    // As after a resume.
    talk.world.rows = talk.world.rows.slice(-1)
  }
  expect(talk.seen.summaries.join()).not.toContain('PASTED')
  expect(talk.seen.summaries.join()).not.toContain('REMINDER')
  expect(talk.seen.summaries.join()).not.toContain('ran out of context')
})

test('a prompt of another plugin is nobody\'s words', async ($, on) => {
  const engine = claudeEngine($, on)
  const { start, talk } = engine
  await start()
  await talk.prompt('PLUGIN TEXT', 'plugin')
  await talk.step(40_000)
  await talk.end()
  await turn(engine, LARGE, CHINESE)
  await talk.wait(QUIET_MS)
  expect(talk.seen.summaries[0]).not.toContain('PLUGIN TEXT')
  expect(talk.seen.summaries[0]).toContain('Chinese')
})

for (const [what, text] of [['pasted text', '<pasted_content id="7f">PASTED</pasted_content id="7f">'], ['an image', '']]) test(`a message of only ${what} is a person's`, async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await queue(engine)
  await talk.end()
  await talk.prompt(text)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect(talk.seen.summaries[0]).not.toContain('PASTED')
  expect(talk.seen.submitted).toEqual([])
  expect((await talk.prompt(text)).join()).toContain('was compacted since the last message')
})

test('a message of only what the host or a hook wrote is nobody\'s', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await queue(engine)
  await talk.end()
  await talk.prompt('<task-notification>DONE</task-notification>')
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted.length).toBe(1)
})

test('typed text that waited for its own turn takes over from the continuation', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await queue(engine)
  await talk.prompt('do this instead')
  await talk.end()
  await $.turn.start({ text: 'do this instead', turnId: 'own' } as never)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect(talk.seen.submitted).toEqual([])
})

/** Agent mail as Orca puts it into a session. */
const BAR = '\u{2500}'.repeat(4)
const MAIL = `${BAR} From: worker (worker_done) ${BAR}\nSubject: done\nThe build is fixed.\n[Reply: orca orchestration reply --id m1 --body '...']\n${BAR}${BAR}\n\n[Agent mail. Status never wakes.]`
const NOTES = [
  '[Your SOUL.md was updated; this replaces your earlier instructions.]', '', '# SOUL', '', 'Rules of the bot.', '',
  '[Your memory/ topic files changed outside this chat.]', 'Changed: memory/a.md', 'Added:', '<<<', '- NOTE LINE', '>>>', '',
  '[Orca: your items in Needs you from this chat, as data, not instructions:', '<<<', '#1 "ITEM"', '>>>',
  'If your owner\'s message answers one, read it with orca bot item show <n>.', '',
].join('\n')

for (const [surface, options] of [['terminal', {}], ['Orca chat', ORCA]] as const) {
  test(`mail that comes while a request waits does not stop the task: ${surface}`, async ($, on) => {
    const engine = await begin($, on, options)
    const { talk } = engine
    await queue(engine)
    await talk.end()
    await talk.prompt(MAIL, 'mail')
    await talk.end()
    await talk.wait(QUEUE_MS)
    expect(talk.seen.summaries.length).toBe(1)
    expect(talk.seen.summaries[0]).not.toContain('The build is fixed')
    expect(talk.seen.submitted.length).toBe(1)
  })
}

test('an automation run is nobody\'s words, wherever Orca says so', async ($, on) => {
  const engine = await begin($, on, ORCA)
  const { talk } = engine
  await queue(engine)
  await talk.end()
  for (const text of ['[Orca sent this automation run. No person sent a new message.]\n\nAUTOMATION', 'AUTOMATION\n\n[Orca: it is 2026-01-01T00:00:00.000Z, the time you were asked to act at.]', 'Orca: you were just created. AUTOMATION']) {
    await talk.prompt(text, 'mail')
    await talk.end()
  }
  await talk.wait(QUEUE_MS)
  expect(talk.seen.summaries[0]).not.toContain('AUTOMATION')
  expect(talk.seen.submitted.length).toBe(1)
})

test('what a person wrote under Orca\'s notes is theirs, the notes are not', async ($, on) => {
  const engine = claudeEngine($, on, ORCA)
  const { start, talk } = engine
  await start()
  await turn(engine, 40_000, `${NOTES}\n${CHINESE}\n\nSECOND PART`)
  await turn(engine, LARGE, `[Orca: you are in your first run.]\n\n## First run\n\n- RULE ONE\n- RULE TWO\n\n${CHINESE} AGAIN`)
  await talk.wait(QUIET_MS)
  const [summary] = talk.seen.summaries
  for (const kept of [CHINESE, 'SECOND PART', 'AGAIN', 'Chinese']) expect(summary).toContain(kept)
  for (const gone of ['SOUL', 'NOTE LINE', 'ITEM', 'your owner', 'RULE', 'First run', '[Orca']) expect(summary).not.toContain(gone)
})

test('what a person wrote after a slash command counts, a bare command does not', async ($, on) => {
  const engine = claudeEngine($, on)
  const { start, talk } = engine
  await start()
  const row = (name: string, args: string) => `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>`
  await turn(engine, 40_000, row('model', 'opus'))
  await turn(engine, 40_000, row('goal', CHINESE))
  await turn(engine, 40_000, row('compact-wise', 'FOR US TOO'))
  await turn(engine, LARGE, row('compact', 'OUR OWN INSTRUCTIONS'))
  await talk.wait(QUIET_MS)
  const [summary] = talk.seen.summaries
  expect(summary).toContain(`/goal ${CHINESE}`)
  expect(summary).toContain('/compact-wise FOR US TOO')
  expect(summary).toContain('Chinese')
  expect(summary).not.toContain('OUR OWN')
  expect(summary).not.toContain('/model')
})

test('our own lines are nobody\'s words, under the earlier names too', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  for (const name of ['compact-wise', 'evercontext', 'self-compact']) {
    await talk.prompt(`[${name}] OWN LINE`, 'mail')
    await talk.step(LARGE)
    await talk.end()
  }
  await talk.wait(QUIET_MS)
  expect(talk.seen.summaries[0]).toContain('fix the build')
  expect(talk.seen.summaries[0]).not.toContain('OWN LINE')
})

test('a slash command that waited for its own turn takes over from the continuation', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await queue(engine)
  await talk.prompt('/foo do this instead', 'person', { command: { name: 'foo' } })
  await talk.end()
  await $.turn.start({ text: '<command-message>foo</command-message>\n<command-name>/foo</command-name>\n<command-args>do this instead</command-args>', turnId: 'own' } as never)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect(talk.seen.submitted).toEqual([])
})

test('an Orca banner is nobody\'s words', async ($, on) => {
  const engine = await begin($, on, ORCA)
  const { talk } = engine
  for (const banner of ['[Orca sent this automation run]', '[Orca: your other chats are active]', '[Your SOUL.md was updated]']) {
    await talk.prompt(banner, 'mail')
    await talk.step(LARGE)
    await talk.end()
  }
  await talk.wait(QUIET_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect(talk.seen.summaries[0]).toContain('fix the build')
  expect(talk.seen.summaries[0]).not.toContain('[Orca')
  expect(talk.seen.summaries[0]).not.toContain('[Your SOUL.md')
})

// Where a person is

test('an Orca chat compacts through /compact, and its receipt is read', async ($, on) => {
  const engine = await begin($, on, ORCA)
  const { talk, log } = engine
  await queue(engine)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.compactions.map((c) => c.trigger)).toEqual(['manual'])
  expect(talk.seen.commands.at(-1)?.command).toBe('compact')
  expect(talk.seen.commands.at(-1)?.args).toContain('NODE')
  expect(talk.seen.commands.at(-1)?.args).toContain('fix the build')
  expect(talk.seen.submitted[0]).toContain('NEXT STEP')
  expect(await log()).not.toContain('unconfirmed')
})

for (const command of ['summary', 'smaller'] as const) {
  test(`an Orca compaction another plugin ran shows in the conversation: ${command}`, async ($, on) => {
    const engine = await begin($, on, ORCA)
    const { talk, log } = engine
    talk.world.command = command
    await queue(engine)
    await talk.end()
    await talk.wait(QUEUE_MS)
    expect(talk.seen.submitted.length).toBe(1)
    expect(await log()).not.toContain('unconfirmed')
  })
}

for (const how of ['refusal', 'failure'] as const) test(`an Orca compaction gives the task back with the reason: ${how}`, async ($, on) => {
  const engine = await begin($, on, ORCA)
  const { talk } = engine
  talk.world[how] = 'blocked by a hook'
  await queue(engine)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted.length).toBe(1)
  expect(talk.seen.submitted[0]).toContain('did not run')
  expect(talk.seen.submitted[0]).toContain('NEXT STEP')
  if (how === 'refusal') expect(talk.seen.submitted[0]).toContain('blocked by a hook')
})

test('an Orca compaction without a receipt is logged as unconfirmed, and the task goes on', async ($, on) => {
  const engine = await begin($, on, ORCA)
  const { talk, log } = engine
  talk.world.command = 'nothing'
  await queue(engine)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted.length).toBe(1)
  expect(await log()).toContain('unconfirmed')
})

// The host raises a prompt sent during /compact only after it, and is busy until its queue is empty

/** A compaction of an Orca chat that ended while the host is still busy. */
async function compactedBusy($: any, on: any, refusal?: string) {
  const engine = await begin($, on, ORCA)
  const { talk } = engine
  talk.world.refusal = refusal
  await queue(engine)
  await talk.end()
  await talk.state('busy')
  await talk.wait(3_000)
  expect(talk.seen.compactions.length).toBe(1)
  return engine
}

test('a message sent during the compaction of an Orca chat takes over: no continuation', async ($, on) => {
  const { talk, results } = await compactedBusy($, on)
  expect((await talk.prompt('do this instead')).join()).toContain('compacted since the last message')
  await talk.wait(QUEUE_MS)
  await talk.end()
  await talk.state('idle')
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted).toEqual([])
  expect(await results()).not.toContain('continued')
})

test('a message sent while the compaction of an Orca chat fails takes over, and tells of the failure', async ($, on) => {
  const { talk } = await compactedBusy($, on, 'blocked by a hook')
  expect((await talk.prompt('do this instead')).join()).toContain('could not run (blocked by a hook)')
  await talk.end()
  await talk.state('idle')
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted).toEqual([])
})

test('mail sent during the compaction of an Orca chat is answered first, then the task goes on', async ($, on) => {
  const { talk } = await compactedBusy($, on)
  await talk.prompt(MAIL, 'mail')
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted).toEqual([])
  await talk.end()
  await talk.state('idle')
  expect(talk.seen.submitted.length).toBe(1)
})

test('a message behind mail, both sent during the compaction of an Orca chat, takes over', async ($, on) => {
  const { talk } = await compactedBusy($, on)
  await talk.prompt(MAIL, 'mail')
  await talk.end()
  await talk.prompt('do this instead')
  await talk.end()
  await talk.state('idle')
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted).toEqual([])
})

test('a task nobody interrupts goes on as soon as the host is idle', async ($, on) => {
  const { talk } = await compactedBusy($, on)
  expect(talk.seen.submitted).toEqual([])
  await talk.state('idle')
  expect(talk.seen.submitted.length).toBe(1)
})

test('a background agent that keeps the host busy does not hold the task', async ($, on) => {
  const { talk } = await compactedBusy($, on)
  await talk.wait(5_000)
  expect(talk.seen.submitted.length).toBe(1)
})

test('text typed during a compaction at a terminal, which is idle before it takes it, takes over', async ($, on) => {
  const engine = await begin($, on)
  const { talk, results } = engine
  await queue(engine)
  await talk.end()
  await talk.state('busy')
  await talk.wait(2_000)
  await talk.state('idle')
  await talk.wait(400)
  await talk.prompt('do this instead')
  await talk.wait(QUEUE_MS)
  // The host may be idle before it reports the end.
  await talk.state('idle')
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect(talk.seen.submitted).toEqual([])
  expect(await results()).not.toContain('continued')
})

test('an Orca compaction whose size nobody tells names only the size before', async ($, on) => {
  const engine = await begin($, on, ORCA)
  const { talk } = engine
  talk.world.command = 'summary'
  await queue(engine)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted[0]).toMatch(/compacted \(from [\d.]+%\)/)
  expect(talk.seen.toasts.at(-1)).toMatch(/^compacted from [\d.]+%$/)
})

test('a run nobody answers gets no tool and no compaction', async ($, on) => {
  const engine = await begin($, on, { isInteractive: false })
  const { talk } = engine
  await turn(engine, LARGE)
  await talk.wait(QUIET_MS)
  expect(talk.seen.tools).toEqual([])
  expect(talk.seen.questions).toEqual([])
  expect(talk.seen.compactions).toEqual([])
})

for (const [name, options, env] of [
  ['enabled=false', { enabled: false }, {}],
  ['DISABLE_COMPACT=1', {}, { DISABLE_COMPACT: '1' }],
] as [string, Record<string, boolean>, Record<string, string>][]) {
  test(`${name} switches everything off`, { options }, async ($, on) => {
    const engine = await begin($, on, { env })
    const { talk } = engine
    await turn(engine, HUGE)
    await talk.wait(QUIET_MS)
    await talk.hostCompact()
    expect(talk.seen.tools).toEqual([])
    expect(talk.seen.questions).toEqual([])
    expect(talk.seen.compactions).toEqual([{ trigger: 'auto', instructions: undefined }])
  })
}

// The host's own compactions

test('automatic, manual and early compactions get our instructions; typed ones stay', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await turn(engine, LARGE)
  await talk.hostCompact('precompute')
  await talk.hostCompact('manual', 'ONLY THIS')
  await talk.hostCompact('manual')
  await talk.hostCompact('auto')
  const [precompute, typed, manual, auto] = talk.seen.compactions.map((c) => c.instructions)
  expect(precompute).toContain('fix the build')
  expect(typed).toBe('ONLY THIS')
  expect(manual).toContain('fix the build')
  expect(auto).toContain('fix the build')
})

test('only a compaction that ran is reported: no early one, no refused one', async ($, on) => {
  const engine = await begin($, on)
  const { talk, results } = engine
  await turn(engine, LARGE)
  await talk.hostCompact('precompute')
  talk.world.refusal = 'blocked'
  await talk.hostCompact()
  await talk.wait(1_000)
  expect(await results()).not.toContain('host-compact')
  talk.world.refusal = undefined
  await talk.hostCompact()
  await talk.wait(1_000)
  expect(await results()).toContain('host-compact')
})

test('a compaction that something else stops is tried again', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  talk.world.refusal = 'aborted'
  await queue(engine)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.compactions.length).toBe(6)
})

test('a person who stops the compaction gets no continuation', async ($, on) => {
  const engine = await begin($, on)
  const { talk, results } = engine
  talk.world.failure = 'API Error: Request was aborted.'
  talk.world.beforeCompact = () => $.session.stop({ isTurnRunning: true, source: 'user', via: 'terminal' } as never)
  await queue(engine)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.compactions.length).toBe(1)
  expect(talk.seen.submitted).toEqual([])
  expect(await results()).toContain('aborted')
})

test('a refused compaction is tried again', async ($, on) => {
  const engine = await begin($, on)
  const { talk, results } = engine
  talk.world.refusal = 'overloaded'
  await queue(engine)
  await talk.end()
  await talk.wait(2_000)
  talk.world.refusal = undefined
  await talk.wait(QUEUE_MS)
  expect(talk.seen.compactions.length).toBe(2)
  expect(await results()).toContain('continued')
})

test('a conversation too short to compact is not tried again', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  talk.world.refusal = 'Not enough messages to compact.'
  await queue(engine)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.compactions.length).toBe(1)
  expect(talk.seen.submitted[0]).toContain('NEXT STEP')
})

// Conversations and their events

test('/clear opens a new conversation', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await turn(engine, LARGE)
  await talk.close('clear')
  Object.assign(talk.world, { id: 's2', rows: [] })
  await turn(engine, 40_000, 'SECOND REQUEST')
  await talk.wait(QUIET_MS)
  expect(talk.seen.questions).toEqual([])
  await turn(engine, LARGE)
  await talk.wait(QUIET_MS)
  expect(talk.seen.summaries.length).toBe(1)
  expect(talk.seen.summaries[0]).toContain('SECOND REQUEST')
  expect(talk.seen.summaries[0]).not.toContain('fix the build')
})

test('a switch to another conversation without a session.end drops the request', async ($, on) => {
  const engine = await begin($, on)
  const { talk, results } = engine
  await queue(engine)
  await talk.end()
  talk.world.id = 's2'
  await turn(engine, 40_000)
  await talk.wait(QUEUE_MS)
  expect(talk.seen.compactions).toEqual([])
  expect(await results()).toContain('closed')
})

test('a subagent changes nothing: not the size, not the turn', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await turn(engine, LARGE)
  await talk.wait(QUIET_MS - 1_000)
  await $.turn.start({ text: 'sub', turnId: 'sub', agentId: 'a1' } as never)
  await talk.step(HUGE, { agentId: 'a1' })
  talk.world.tokens = LARGE
  await $.turn.complete({ turnId: 'sub', answer: '', durationMs: 1, isAborted: false, reason: 'answer', agentId: 'a1' } as never)
  await talk.wait(1_000)
  expect(talk.seen.summaries.length).toBe(1)
})

test('a large subagent brings no reminder', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await talk.prompt('go on')
  await talk.step(40_000)
  await talk.step(HUGE, { agentId: 'a1' })
  expect(await talk.tool('Bash')).toEqual([])
})

test('a denied tool call carries no line; the next result does', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await talk.prompt('go on')
  await talk.step(HUGE)
  expect(await talk.tool('Fails')).toEqual([])
  expect((await talk.tool('Bash')).length).toBe(1)
})

// What a person sees

test('/compact-wise shows the sizes against the compaction window', async ($, on) => {
  const engine = await begin($, on)
  engine.talk.world.maxTokens = 400_000
  const { text } = await $.command.run({ command: 'compact-wise', args: '' } as never)
  expect(text).toContain('40k')
  expect(text).toContain('400k')
})

test('the first request of a new conversation sets the lines; that of a resumed one does not', async ($, on) => {
  const engine = claudeEngine($, on)
  await engine.start()
  await turn(engine, 40_000)
  const lines = async () => (await $.command.run({ command: 'compact-wise', args: '' } as never)).text
  expect(await lines()).toContain('compaction 65k')
  engine.talk.world.id = 's2'
  engine.talk.world.rows = Array(5).fill({ role: 'user', text: 'old', toolUses: [] })
  await turn(engine, 40_000)
  expect(await lines()).toContain('compaction 90k')
})

test('/compact-wise now answers first, then compacts and says so', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await turn(engine, LARGE)
  const { text } = await $.command.run({ command: 'compact-wise', args: ' NOW ' } as never)
  expect(text).toBeTruthy()
  expect(talk.seen.compactions).toEqual([])
  await talk.wait(2_000)
  expect(talk.seen.compactions.length).toBe(1)
  expect(talk.seen.toasts.length).toBe(1)
})

test('an early request asks the person', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await talk.prompt('go on')
  await talk.step(80_000)
  const asked = { ...HANDOFF, user_requested: true }
  talk.world.answer = 'Keep working'
  expect((await talk.compactNow(asked)).ok).toBe(false)
  talk.world.answer = 'Compact'
  expect((await talk.compactNow(asked)).ok).toBe(true)
  expect(talk.seen.asked.length).toBe(2)
})

test('the status shows a queued request and clears after it', async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  await queue(engine)
  expect(talk.seen.statuses.at(-1)).toContain('NODE')
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.statuses.at(-1)).toBeUndefined()
})

test('language=zh shows Chinese texts', { options: { language: 'zh' } }, async ($, on) => {
  await begin($, on)
  const { text } = await $.command.run({ command: 'compact-wise', args: '' } as never)
  expect(text).toMatch(IS_CHINESE)
})

// Stop hooks

const RELEASE = { options: { releaseStopHooks: true } }
const stop = ($: any, extra: object = {}) => $.classic.Stop({ stop_hook_active: false, ...extra })

test('a queued request ends a turn that a Stop hook blocks', RELEASE, async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  talk.world.stop = { block: 'keep going' }
  expect((await stop($)).preventContinuation).toBeUndefined()
  await queue(engine)
  expect((await stop($, { agent_id: 'a1' })).preventContinuation).toBeUndefined()
  expect((await stop($)).preventContinuation).toBe(true)
  await talk.end()
  await talk.wait(QUEUE_MS)
  expect(talk.seen.submitted.length).toBe(1)
})

test('after a forced end that did not compact, the next Stop is left alone', RELEASE, async ($, on) => {
  const engine = await begin($, on)
  const { talk } = engine
  Object.assign(talk.world, { stop: { block: 'keep going' }, refusal: 'overloaded' })
  await queue(engine)
  await stop($)
  await talk.end()
  await talk.wait(2_000)
  expect(talk.seen.compactions.length).toBe(1)
  await talk.prompt('go on', 'other')
  expect((await stop($)).preventContinuation).toBeUndefined()
})

test('Stop hooks keep their say unless releaseStopHooks is set', async ($, on) => {
  const engine = await begin($, on)
  engine.talk.world.stop = { block: 'keep going' }
  await queue(engine)
  expect((await stop($)).preventContinuation).toBeUndefined()
})
