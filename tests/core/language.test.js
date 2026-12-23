import assert from 'node:assert/strict'
import test from 'node:test'
import { chatLanguage, mergeRules, resolveRules, rulesLine, textLanguage } from '../../core/language.js'

// Chinese is escaped: source files stay ASCII.
const FIX_IT = '\u{628a}\u{8fd9}\u{4e2a}\u{95ee}\u{9898}\u{4fee}\u{4e00}\u{4e0b}\u{ff0c}\u{7136}\u{540e}\u{544a}\u{8bc9}\u{6211}\u{7ed3}\u{679c}' // "fix this and tell me the result"
const LOOK = '\u{770b}\u{4e0b}\u{8fd9}\u{4e2a}' // "look at this"
const EN = 'Please fix the failing test and push it.'

test('language: a Chinese sentence full of identifiers, paths and commands is Chinese', () => {
  for (const text of [
    '\u{628a} parseVerdict\u{3001}learnP\u{3001}pickP \u{548c} gainScale \u{632a}\u{5230} core/lines.js',
    '\u{8dd1} npm test',
    '\u{770b} hosts/claude/register.js:1206 \u{548c} C:/Users/me/a b/c.txt \u{7684} TypeError',
    '\u{628a} retry timer \u{7684} cancel \u{632a}\u{5230} finally \u{91cc}\u{ff0c}\u{522b}\u{8ba9} pending promise \u{6cc4}\u{6f0f}\u{5230} next session',
    '\u{53c2}\u{8003}https://example.com/the/page/of/this\u{ff0c}\u{7136}\u{540e}\u{6539}',
    'Array<string> \u{6539}\u{6210} Set<number>',
    '\u{597d}',
    '\u{6539}\u{6210} 1920\u{d7}1080', '\u{8d85}\u{8fc7} 5 \u{3bc}s', '\u{95ee} Jos\u{e9} \u{8fd9}\u{4e2a}',
    `[Image #1] ${LOOK}`, `/goal ${LOOK}`,
  ]) assert.equal(textLanguage(text), 'zh', text)
})

test('language: an English sentence is English, also around a Chinese name', () => {
  assert.equal(textLanguage(EN), 'en')
  assert.equal(textLanguage('Please make it 1920\u{d7}1080 for the banner.'), 'en')
  assert.equal(textLanguage('What does the word \u{538b}\u{7f29} mean in the header of this file?'), 'en')
})

test('language: quoted material does not count', () => {
  const english = 'the build is broken and it needs to be fixed by you'
  const quoted = [
    `\`\`\`\n${english}\n\`\`\``, `\`\`\`\n${english}`, `~~~\n${english}\n~~~`, `\`${english}\``,
    `> ${english}`, `    ${english}`, `<pasted_content id="1">\n${english}\n\n${english}\n</pasted_content>`,
    `<system-reminder>${english}</system-reminder>`, `[compact-wise] ${english}`, `[evercontext] ${english}`, `$ echo ${english}`, `/review ${english}`,
    `2026-12-23T01:02:03Z ${english}`, `12:30:01 ${english}`, `ERROR ${english}`, `npm ERR! ${english}`, `TypeError: ${english}`,
    `error[E0308]: ${english}`, `    at run (/srv/a.js:1:2)`, `{"message": "${english}"}`, 'https://example.com/what/is/this/for/you',
  ]
  for (const text of quoted) {
    assert.equal(textLanguage(text), undefined, text)
    assert.equal(textLanguage(`${LOOK}\n${text}`), 'zh', text)
  }
})

test('language: unsure is undefined, not a guess', () => {
  for (const text of [
    '', 'ok', 'npm test && git push origin main', 'src/a.js', 'continue',
    'Corrige le bug dans la fonction principale', 'Bitte pr\u{fc}fe das f\u{fc}r mich, it is not the same',
    '\u{3053}\u{308c}\u{3092}\u{76f4}\u{3057}\u{3066}\u{304f}\u{3060}\u{3055}\u{3044}', '\u{c774}\u{ac83}\u{c744} \u{ace0}\u{ccd0} \u{c8fc}\u{c138}\u{c694}',
    `${FIX_IT}\n${EN}`,
  ]) assert.equal(textLanguage(text), undefined, text)
})

test('language: only the start of a huge text is read', () => {
  assert.equal(textLanguage(`${' '.repeat(19_000)}\n${EN}`), 'en')
  assert.equal(textLanguage(`${' '.repeat(20_000)}\n${EN}`), undefined)
})

test('language: English mail and reminders at the end of a Chinese chat do not make it English', () => {
  const mail = Array(8).fill('You have a new message from the coordinator. Please read it and reply to the thread.')
  assert.equal(chatLanguage({ first: FIX_IT, recent: [...Array(9).fill(FIX_IT), ...mail] }), 'zh')
  assert.equal(chatLanguage({ first: FIX_IT, recent: mail }), undefined)
  assert.equal(chatLanguage({ recent: mail }, 'zh'), undefined, 'the host lost the Chinese messages')
  assert.equal(chatLanguage({ recent: ['<system-reminder>it is the rule for you</system-reminder>'] }), undefined)
})

test('language: any Chinese typed keeps English mail from naming the language', () => {
  const mail = 'Please read the brief and reply to the thread.'
  for (const mixed of [`${LOOK}\n${EN}`, `${LOOK} review the diff and check if the tests pass for you`, `> ${LOOK}`]) {
    assert.notEqual(textLanguage(mixed), 'zh', mixed)
    assert.equal(chatLanguage({ first: mixed, recent: [mixed, mail, mail] }), undefined, mixed)
  }
})

test('language: a chat in one language has that language', () => {
  assert.equal(chatLanguage({ first: EN, recent: [EN, 'ok', EN] }), 'en')
  assert.equal(chatLanguage({ first: EN, recent: [FIX_IT, FIX_IT] }), 'zh')
  assert.equal(chatLanguage({ recent: [] }), undefined)
  assert.equal(chatLanguage({ recent: [] }, 'zh'), 'zh')
})

test('language: compact_now wins over the config, the config over detection', () => {
  const none = { chat: '', outputs: [] }
  const tool = { chat: 'Maori', outputs: ['commits: English'] }
  assert.deepEqual(resolveRules(tool, 'zh', 'en'), { rules: tool, source: 'tool' })
  assert.deepEqual(resolveRules(none, 'zh', 'en'), { rules: { chat: '\u{4e2d}\u{6587}', outputs: [] }, source: 'config' })
  assert.deepEqual(resolveRules(none, undefined, 'zh'), { rules: { chat: 'Chinese', outputs: [] }, source: 'detected' })
  assert.deepEqual(resolveRules(none, undefined, undefined), { rules: none, source: 'none' })
})

test('language: each part of an earlier compact_now stands until a later one names it', () => {
  const before = { chat: 'Chinese', outputs: ['code: English'] }
  assert.deepEqual(mergeRules(before, { chat: '', outputs: [] }), before)
  assert.deepEqual(mergeRules(before, { chat: 'English', outputs: [] }), { chat: 'English', outputs: ['code: English'] })
  assert.deepEqual(mergeRules(before, { chat: '', outputs: ['PR: English'] }), { chat: 'Chinese', outputs: ['PR: English'] })
})

test('language: the rules are one line, and nothing when there are none', () => {
  assert.match(rulesLine({ chat: 'Chinese', outputs: ['code:\n English'] }, undefined) ?? '', /: Chat: Chinese \| code: English$/)
  assert.equal(rulesLine({ chat: '', outputs: [] }, undefined), undefined)
})
