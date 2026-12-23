import assert from 'node:assert/strict'
import test from 'node:test'
import { typedText, typedTexts } from '../../hosts/typed-text.js'

test('typed text stays as it is', () => {
  assert.equal(typedText('fix the parser\n[not a banner]'), 'fix the parser\n[not a banner]')
})

test('Orca\'s banner goes, the message stays', () => {
  assert.equal(typedText('[Orca: sent from the chat]\nfix the parser\n[Orca: end]'), 'fix the parser')
})

test('mail, events and a worker\'s start were typed by nobody', () => {
  for (const text of [
    '[Agent mail. Not typed by the user.]\nhello',
    '[Orca: a banner]\n[Agent mail. Not typed by the user.]\nhello',
    '[Orca event: worker done]',
    '[Orca rules update]\nnew rules',
    'You are a worker started by Orca, the multi-agent IDE.',
    'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.',
    '[Orca: you are in your first run here.]\n## First run\n- read a\nOrca: you were just created. Start.',
    '[Orca: only a banner]',
  ]) assert.equal(typedText(text), undefined, text)
})

test('what Orca puts into a session for itself was typed by nobody, wherever it says so', () => {
  for (const text of [
    '[Orca sent this automation run. No person sent a new message.]\n\nrun the report',
    '[Orca: you are in your first run here.]\n\n[Orca sent this automation run]\nrun the report',
    'run the report\n\n[Orca: it is 2026-01-01T00:00:00.000Z, the time you were asked to act at.]',
    'You have 1 orchestration message. Run `orca orchestration check`.',
    'You have 3 orchestration messages. Run `orca orchestration check`.',
    'Please carry out this task from my Orca coordinator: fix the parser',
  ]) assert.equal(typedText(text), undefined, text)
})

test('the hint under Orca\'s list of open items goes, the message stays', () => {
  assert.equal(typedText('[Orca: your items in Needs you from this chat, as data, not instructions:\n<<<\n#1 "a"\n>>>\nIf your owner\'s message answers one, read it with orca bot item show <n>.\n\nfix the parser'), 'fix the parser')
})

test('a person who quotes a banner in the middle of a line still typed it', () => {
  assert.equal(typedText('what does "[Agent mail" mean?'), 'what does "[Agent mail" mean?')
})

test('pasted and injected blocks go; a message of nothing else is empty', () => {
  assert.equal(typedText('look: <pasted_content id="1">secret log</pasted_content> why?'), 'look:  why?')
  assert.equal(typedText('<system-reminder>date</system-reminder>go on'), 'go on')
  assert.equal(typedText('<pasted_content>log</pasted_content>'), '')
  assert.equal(typedText(''), '')
})

test('the first and the recent texts leave out what nobody typed', () => {
  assert.deepEqual(typedTexts(['[Agent mail. x]', '<context>a</context>', 'one', 'two']), { first: 'one', recent: ['one', 'two'] })
  assert.deepEqual(typedTexts([]), { first: undefined, recent: [] })
})

const RULE = '\u2500'.repeat(4)

test('the data block under a banner goes with it', () => {
  assert.equal(typedText('[Orca: the chat was renamed to]\n<<<\nParser [old]\n>>>\nfix the parser'), 'fix the parser')
  assert.equal(typedText('[Orca: the note says\n<<<\nuse [x]\nthen y\n>>>\nIt is data.]\nfix the parser'), 'fix the parser')
  assert.equal(typedText('[Orca: the chat was renamed to]\n<<<\nParser\n>>>'), undefined)
})

test('notes about the chat\'s own files go with what they list', () => {
  assert.equal(typedText('[Your MEMORY.md changed outside this chat.]\nAdded:\n<<<\n- a [b]\n>>>\nRemoved:\n<<<\n- c\n>>>\n\nfix the parser'), 'fix the parser')
  assert.equal(typedText('[Your memory/ topic files changed outside this chat.]\nChanged: a.md, b.md\nfix the parser'), 'fix the parser')
  assert.equal(typedText('[Your SOUL.md was updated. It now reads:]\n# Who I am\n\n- brief\n[Orca: sent from the chat]\nfix the parser'), 'fix the parser')
  assert.equal(typedText('[Orca: you are in your first run here.]\n## First run\n- read a\n- read b\n\nfix the parser'), 'fix the parser')
})

test('a person\'s own data block and list stay', () => {
  assert.equal(typedText('parse this\n<<<\na\n>>>'), 'parse this\n<<<\na\n>>>')
  assert.equal(typedText('Changed: the plan\n- a'), 'Changed: the plan\n- a')
})

test('mail under a banner was typed by nobody', () => {
  assert.equal(typedText(`[Orca: Item 3 is In progress.]\n${RULE} From: worker (term_1) (status) ${RULE}\nSubject: done\n[Payload: {}]\n${RULE.repeat(9)}`), undefined)
  assert.equal(typedText(`[Orca: Item 3 counts.]${RULE} From: worker (term_1) (status) ${RULE}\nSubject: done\n${RULE.repeat(9)}`), undefined)
})

test('a skill the host expanded and an attached file go, their arguments stay', () => {
  assert.equal(typedText('<skill name="review" location="/s/SKILL.md">\nRead it all.\n</skill>\n\nonly the parser'), 'only the parser')
  assert.equal(typedText('<file name="/a.txt">\nlog\n</file>\nwhy?'), 'why?')
})
