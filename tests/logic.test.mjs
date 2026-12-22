import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULTS, resolveConfig } from '../lib/config.js';
import { fmtTokens, gainScale, learnP, linesFor, pickP } from '../lib/gate.js';
import { addPSample, loadProfile, updateProfile } from '../lib/profile.js';
import {
  INSTRUCTIONS_CAP, buildContinuation, buildQuietInstructions, dominantLang, mergeLanguage, normalizeHandoff, renderHandoff,
} from '../lib/handoff.js';
import { NOTES_CAP, askModel, parseVerdict, sentTranscript } from '../lib/judge.js';
import { collectRecallRecords, searchRecall } from '../lib/recall.js';
import { STRINGS, strings } from '../lib/strings.js';
import { apply, loadConfig, userAskedToCompact } from '../extensions/self-compact.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `pi-self-compact-${name}-`));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function until(predicate, label, ms = 3_000) {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`);
    await delay(5);
  }
}

// ---- gate ----

const OPUS = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
const auto = { quietGainK: null, steerGainK: null };

test('lines at the reference price are P + 35K / 70K / 130K', () => {
  assert.deepEqual(linesFor({ p: 40_000, limit: 983_616, cost: OPUS, config: auto }), {
    p: 40_000, limit: 983_616, floor: 75_000, quiet: 110_000, steer: 170_000,
  });
});

test('default gains follow the cache-read price of the model, explicit gains do not', () => {
  assert.equal(gainScale(OPUS), 1);
  assert.ok(Math.abs(gainScale({ input: 2, cacheRead: 0.2 }) - Math.SQRT1_2) < 1e-9);
  assert.equal(gainScale({ input: 2, cacheRead: 0.5 }), 0.5);
  assert.equal(gainScale({ input: 0.3, cacheRead: 0.003 }), 1.5);
  for (const cost of [undefined, { input: 0, cacheRead: 0 }, { input: 2, cacheRead: 0 }]) assert.equal(gainScale(cost), 1);
  const cheap = linesFor({ p: 40_000, limit: 983_616, cost: { input: 2, cacheRead: 0.5 }, config: { quietGainK: 70, steerGainK: 130 } });
  assert.equal(cheap.quiet, 110_000);
  assert.equal(cheap.steer, 170_000);
});

test('quiet and steer stay under 0.8 x the auto-compaction limit and never below P + 25K', () => {
  const small = linesFor({ p: 30_000, limit: 111_616, cost: OPUS, config: auto });
  assert.equal(small.quiet, 89_293);
  assert.equal(small.steer, 89_293);
  assert.equal(small.floor, 65_000);
  const tiny = linesFor({ p: 30_000, limit: 47_616, cost: OPUS, config: auto });
  assert.deepEqual([tiny.floor, tiny.quiet, tiny.steer], [55_000, 55_000, 55_000]);
});

test('learnP smooths normal samples, damps outliers and resets after three', () => {
  let est = learnP(undefined, 100_000);
  assert.deepEqual(est, { p: 100_000, n: 1 });
  est = learnP(est, 110_000);
  assert.equal(est.p, 103_000);
  est = learnP(est, 400_000);
  assert.ok(Math.abs(est.p - 103_000) < 31_000);
  est = learnP(est, 400_000);
  est = learnP(est, 400_000);
  assert.ok(est.p > 250_000);
});

test('pickP prefers session sample, then trusted project, global, estimate', () => {
  const profile = { byProject: { '/p': { p: 70_000, n: 3 } }, global: { p: 80_000, n: 5 } };
  assert.equal(pickP(profile, '/p', 55_000, 10_000), 55_000);
  assert.equal(pickP(profile, '/p', undefined, 10_000), 70_000);
  assert.equal(pickP(profile, '/other', undefined, 10_000), 80_000);
  assert.equal(pickP({ byProject: {} }, '/x', undefined, 20_000), 20_000);
});

test('fmtTokens formats compact labels', () => {
  assert.equal(fmtTokens(999), '999');
  assert.equal(fmtTokens(620_000), '620k');
  assert.equal(fmtTokens(1_250_000), '1.3M');
});

// ---- config ----

test('config ignores removed keys, and an invalid value keeps its default', () => {
  const { config, invalid } = resolveConfig({ hardBlock: true, floorCalls: 1, quietAfterMin: 0, strategy: 'magic', quietGainK: 40 });
  assert.deepEqual(config, { ...DEFAULTS, quietGainK: 40 });
  assert.deepEqual(invalid, ['quietAfterMin', 'strategy']);
});

test('loadConfig merges project settings over global', () => {
  const home = tmp('cfg');
  const agentDir = path.join(home, 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ selfCompact: { quietAfterMin: 12 } }), 'utf8');
  fs.mkdirSync(path.join(home, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'settings.json'), JSON.stringify({ selfCompact: { language: 'zh' } }), 'utf8');
  assert.deepEqual(loadConfig(home, agentDir), { quietAfterMin: 12, language: 'zh' });
});

// ---- judge ----

test('parseVerdict reads the first line, caps the notes, and refuses anything else', () => {
  assert.deepEqual(parseVerdict('COMPACT: work is closed\nkeep /a/b\nport 81'), { compact: true, reason: 'work is closed', notes: 'keep /a/b\nport 81' });
  assert.equal(parseVerdict('**WAIT**: debugging').compact, false);
  assert.equal(parseVerdict('COMPACT：已收尾').reason, '已收尾');
  assert.equal(parseVerdict(`COMPACT: x\n${'n'.repeat(9_000)}`).notes.length, NOTES_CAP);
  for (const text of ['', undefined, 'I think COMPACT', 'COMPACTING', 'compact it?']) assert.equal(parseVerdict(text), undefined);
});

test('sentTranscript repeats the two changes Pi makes after the context hook', () => {
  const messages = [
    { role: 'system', content: 'base', toolsAdded: [{ name: 'read' }, { name: 'secret' }] },
    { role: 'user', content: 'hi' },
  ];
  assert.equal(sentTranscript(messages, { prompt: 'base' }), messages);
  assert.deepEqual(sentTranscript(messages, { hidden: ['secret'] })[0].toolsAdded, [{ name: 'read' }]);
  assert.equal('toolsAdded' in sentTranscript(messages, { hidden: ['secret', 'read'] })[0], false);
  const forced = sentTranscript(messages, { prompt: 'forced' });
  assert.deepEqual(forced.map((m) => [m.role, m.content]), [['system', 'forced'], ['user', 'hi']]);
  assert.equal(forced[0].toolsAdded.length, 2);
});

test('askModel turns a provider error, a truncated answer and a throw into "no verdict"', async () => {
  const ask = (result) => askModel({
    registry: { streamSimple: () => ({ result }) }, model: {}, transcript: [], question: 'q', signal: new AbortController().signal,
  });
  assert.deepEqual((await ask(async () => ({ stopReason: 'error', errorMessage: '529', content: [] }))).answered, false);
  const cut = await ask(async () => ({ stopReason: 'length', content: [{ type: 'thinking', thinking: 'COMPACT' }] }));
  assert.equal(cut.verdict, undefined);
  assert.equal(cut.answered, true);
  assert.match((await ask(async () => { throw new Error('no auth'); })).error, /no auth/);
});

// ---- handoff ----

test('normalizeHandoff requires node and next_step, keeps list fields', () => {
  const { handoff, missing } = normalizeHandoff({ node: 'plan done', next_step: 'implement', pending: 'a\nb', standing_orders: ['x'] });
  assert.deepEqual(missing, []);
  assert.deepEqual(handoff.pending, ['a', 'b']);
  assert.deepEqual(handoff.standing_orders, ['x']);
  const bad = normalizeHandoff({ node: 'only node' });
  assert.deepEqual(bad.missing, ['next_step']);
});

test('renderHandoff and buildContinuation carry the handoff verbatim', () => {
  const { handoff } = normalizeHandoff({
    node: 'tests green -> ship',
    next_step: 'open the MR',
    standing_orders: ['不要 git push'],
    decisions: ['use sqlite because zero deps'],
    artifacts: ['D:/repo/src/a.js'],
    pending: ['CI wait'],
    language: { chat: 'Chinese' },
  });
  const md = renderHandoff(handoff, { sessionId: 's1', now: '2026-12-17T00:00:00Z', language: 'zh', intent: 'do it', recent: ['do it'] });
  assert.match(md, /# 节点交接：tests green -> ship/);
  assert.match(md, /## 常驻指令（用户原话）/);
  assert.match(md, /不要 git push/);
  assert.doesNotMatch(md, /用户最初的需求/); // skipped while intent is recent
  const cont = buildContinuation(handoff, { beforePct: 20, file: 'C:/x/handoff.md', language: 'zh' });
  assert.match(cont, /上下文已压缩（压缩前 20%/);
  assert.match(cont, /下一步: open the MR/);
  assert.match(cont, /常驻指令（原文）：/);
  assert.match(cont, /待处理（原文）：/);
  assert.match(cont, /self_compact_recall/);
  assert.doesNotMatch(buildContinuation(handoff, { beforePct: 20, file: 'f', language: 'zh', recall: false }), /self_compact_recall/);
});

test('quiet instructions carry rules, notes and user messages, and drop the oldest first over the cap', () => {
  const text = buildQuietInstructions('PRE', {
    language: 'en', rules: { chat: 'Chinese', outputs: ['commits in English'] }, notes: 'NOTE-1',
    prev: { standing_orders: ['no push'], pending: ['CI 42'] }, intent: 'OPENING', recent: ['m1', 'm2'],
  });
  for (const part of ['PRE', 'commits in English', 'NOTE-1', 'no push', 'CI 42', 'OPENING', 'm1', 'm2']) assert.ok(text.includes(part), part);
  const long = buildQuietInstructions('PRE', { language: 'en', notes: 'NOTE-1', recent: [`OLD ${'a'.repeat(5_000)}`, `NEW ${'b'.repeat(5_000)}`] });
  assert.ok(long.length <= INSTRUCTIONS_CAP);
  assert.ok(!long.includes('OLD') && long.includes('NEW') && long.includes('NOTE-1'));
});

test('language helpers detect prose and merge rules', () => {
  assert.equal(dominantLang('好的，完成了。'), 'zh');
  assert.equal(dominantLang('All done, run `npm test` now.'), 'en');
  assert.deepEqual(mergeLanguage(undefined, undefined, 'zh', 'en'), { chat: 'Chinese', outputs: [], source: 'detected' });
  assert.equal(mergeLanguage({ chat: 'English', outputs: [] }, { chat: 'Chinese', outputs: ['commits in English'] }, 'en', 'en').source, 'tool');
});

test('userAskedToCompact accepts requests and rejects negations or questions', () => {
  assert.equal(userAskedToCompact('请压缩一下上下文。'), true);
  assert.equal(userAskedToCompact('请 compact now'), true);
  assert.equal(userAskedToCompact('不要压缩，继续'), false);
  assert.equal(userAskedToCompact('why did you compact?'), false);
  assert.equal(userAskedToCompact('继续'), false);
});

test('both languages define the same strings', () => {
  const keys = (o, at = '') => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? keys(v, `${at}${k}.`) : [`${at}${k}`]));
  assert.deepEqual(keys(STRINGS.zh), keys(STRINGS.en));
});

// ---- profile, recall ----

test('profile updates fold P samples per project and globally', () => {
  const dir = tmp('profile');
  const file = path.join(dir, 'profile.json');
  updateProfile(file, (p) => addPSample(p, '/proj', 30_000));
  const loaded = loadProfile(file);
  assert.equal(loaded.byProject['/proj'].n, 1);
  assert.equal(loaded.global.p, 30_000);
});

test('recall records include compacted messages and search matches by keyword, regex and entry id', () => {
  const S = strings('en');
  const entries = [
    { id: 'e1', timestamp: 't1', type: 'message', message: { role: 'user', content: 'please migrate MIGRATE_TOKEN later' } },
    { id: 'e2', timestamp: 't2', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'I will remember err_code=XR-42.' }] } },
    { id: 'e3', timestamp: 't3', type: 'message', message: { role: 'system', content: 'ignore me' } },
    { id: 'e4', timestamp: 't4', type: 'compaction', summary: 'summary mentions XR-42' },
    { id: 'e5', timestamp: 't5', type: 'custom_message', customType: 'self-compact-continuation', content: 'skip noise' },
  ];
  const records = collectRecallRecords(entries);
  assert.deepEqual(records.map((r) => r.id), ['e1', 'e2', 'e4']);
  const byQuery = searchRecall(entries, { query: 'xr-42' }, S);
  assert.match(byQuery, /2 match\(es\)/);
  assert.match(byQuery, /entry e2/);
  assert.match(byQuery, /entry e4/);
  const byRegex = searchRecall(entries, { query: '/migrate\\s+\\w+\\s+later/i' }, S);
  assert.match(byRegex, /entry e1/);
  const byId = searchRecall(entries, { entry_id: 'e2' }, S);
  assert.match(byId, /err_code=XR-42/);
  assert.equal(searchRecall(entries, { query: 'nope-nothing' }, S), S.recallEmpty);
});

// ---- extension against a fake Pi host ----

const usageOf = (input) => ({ input, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: input + 10, cost: { total: 0 } });
const FAST = { settleMs: 1, retryMs: 1, quietRetryMs: 1 };
const HANDOFF = { node: 'tests green -> ship', next_step: 'open the MR', standing_orders: ['不要 git push'], pending: ['CI wait'], language: { chat: 'Chinese' } };

/** answer: what the model says to the private question (string or async function); compactErrors: failures before a success. */
function makeHost(name, { config = {}, answer = 'WAIT: busy', compactErrors = [], mode = 'rpc' } = {}) {
  const home = tmp(name);
  const dataDir = path.join(home, 'data');
  const agent = path.join(home, 'agent');
  fs.mkdirSync(agent, { recursive: true });
  process.env.PI_CODING_AGENT_DIR = agent;
  fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({
    selfCompact: { language: 'en', dataDir, quietAfterMin: 0.0002, ...config },
  }), 'utf8');

  const handlers = new Map();
  const host = {
    dataDir, tools: new Map(), commands: new Map(), sent: [], asked: [], usages: [], compactions: [], statuses: [], notices: [],
    active: ['read', 'bash'], tokens: 1_000, idle: true, queued: false,
    branch: [{ type: 'message', message: { role: 'user', content: 'hello there' } }],
  };
  const model = { provider: 'p', id: 'm', contextWindow: 1_000_000, cost: OPUS };
  const ctx = {
    mode, model,
    modelRegistry: {
      find: () => model,
      streamSimple(m, context, options) {
        host.asked.push({ model: m, context, options });
        return {
          async result() {
            const text = typeof answer === 'function' ? await answer(host.asked.length) : answer;
            return { role: 'assistant', provider: 'p', model: 'm', stopReason: 'stop', content: [{ type: 'text', text }], usage: usageOf(9) };
          },
        };
      },
    },
    ui: { setStatus: (_key, text) => host.statuses.push(text), notify: (text) => host.notices.push(text) },
    sessionManager: {
      getSessionId: () => 's1', getSessionFile: () => '/s/s1.jsonl', getCwd: () => home, getBranch: () => host.branch, getEntries: () => host.branch,
    },
    getSystemPrompt: () => 'SYS',
    getContextUsage: () => ({ tokens: host.tokens, contextWindow: 1_000_000 }),
    isIdle: () => host.idle,
    hasPendingMessages: () => host.queued,
    async compact(options) {
      host.compactions.push(options);
      const before = await host.emit('session_before_compact', { preparation: { firstKeptEntryId: 'e1', tokensBefore: host.tokens } });
      const error = compactErrors.shift();
      if (error) return void setTimeout(() => options.onError(new Error(error)), 0);
      host.replaced = before?.compaction;
      host.branch.push({ type: 'compaction', summary: 'S' });
      host.tokens = null;
      await host.emit('session_compact', { reason: 'manual', compactionEntry: { tokensBefore: 1 } });
      setTimeout(() => options.onComplete({}), 0);
      return undefined;
    },
  };
  host.ctx = ctx;
  host.emit = async (event, payload = {}) => {
    let last;
    for (const handler of handlers.get(event) ?? []) last = (await handler({ type: event, ...payload }, ctx)) ?? last;
    return last;
  };
  host.log = () => readJsonl(path.join(dataDir, 'log.jsonl'));
  host.results = () => host.log().map((l) => l.result);
  /** One user turn that ends with the context at `tokens`. */
  host.turn = async (tokens, { settle = true } = {}) => {
    await host.emit('input');
    const start = await host.emit('before_agent_start', { messageType: 'user', systemPromptOptions: {} });
    await host.emit('agent_start');
    await host.emit('context_with_system', { messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'hello there' }] });
    host.tokens = tokens;
    await host.emit('turn_end', {
      message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], provider: 'p', model: 'm', thinkingLevel: 'high', stopReason: 'stop', usage: usageOf(tokens) },
      toolResults: [],
    });
    if (settle) await host.emit('agent_settled', { aborted: false });
    return start?.message?.content;
  };
  host.call = async (args) => (await host.tools.get('compact_now').execute('c1', args, undefined, undefined, ctx)).content[0].text;
  host.toolResult = () => host.emit('tool_result', { toolName: 'read', toolCallId: 't', content: [{ type: 'text', text: 'data' }] });
  apply({
    on: (event, handler) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
    registerTool: (def) => host.tools.set(def.name, def),
    registerCommand: (command, options) => host.commands.set(command, options),
    sendMessage: (message, options) => host.sent.push({ message, options }),
    appendUsage: (entry) => host.usages.push(entry),
    getActiveTools: () => [...host.active],
    getAllTools: () => [...host.tools.values()],
    setActiveTools: (names) => { host.active = [...names]; },
    getSettings: () => ({}),
  }, FAST);
  return host;
}

test('quiet COMPACT: asks behind the unchanged prefix, compacts with the notes, submits nothing', async () => {
  const host = makeHost('compact', { answer: 'COMPACT: closed\nKEEP-42' });
  await host.emit('session_start');
  assert.deepEqual(host.active, ['read', 'bash', 'compact_now', 'self_compact_recall']);
  await host.turn(150_000);
  await until(() => host.results().includes('quiet'), 'quiet compaction');
  const [{ context, options }] = host.asked;
  assert.deepEqual(context.messages.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.match(context.messages.at(-1).content[0].text, /exactly COMPACT or WAIT/);
  assert.equal(options.reasoning, 'high');
  assert.equal(options.sessionId, 's1');
  assert.equal(options.disableContinuation, true);
  assert.equal(host.compactions.length, 1);
  assert.match(host.compactions[0].customInstructions, /KEEP-42/);
  assert.equal(host.usages.length, 1);
  assert.equal(JSON.stringify(host.usages).includes('KEEP-42'), false);
  await delay(20);
  assert.equal(host.sent.length, 0);
  // The next user prompt carries one line, once; its usage is the new P sample.
  const note = await host.turn(40_000);
  assert.match(note, /^\[self-compact\] The context was compacted while the session was quiet.*self_compact_recall.*Language rules still apply: Chat: English$/);
  assert.equal(await host.turn(41_000), undefined);
  assert.equal(loadProfile(path.join(host.dataDir, 'profile.json')).global.p, 40_000);
});

test('quiet WAIT: does not compact, asks again only after 10K more', async () => {
  const host = makeHost('wait', { answer: 'WAIT: debugging' });
  await host.emit('session_start');
  await host.turn(150_000);
  await until(() => host.results().includes('judge:wait'), 'verdict');
  await delay(40);
  assert.equal(host.compactions.length, 0);
  assert.equal(host.sent.length, 0);
  await host.turn(159_000);
  await delay(40);
  assert.equal(host.asked.length, 1);
  await host.turn(160_000);
  await until(() => host.asked.length === 2, 'second question');
  await delay(40);
  assert.equal(host.compactions.length, 0);
});

test('no usable verdict or a failed request: no compaction', async () => {
  for (const answer of ['Probably fine to compact.', async () => { throw new Error('529'); }]) {
    const host = makeHost('noverdict', { answer });
    await host.emit('session_start');
    await host.turn(150_000);
    await until(() => host.results().includes('judge:failed'), 'failed verdict');
    await delay(30);
    assert.equal(host.compactions.length, 0);
  }
});

test('input during the question voids the verdict', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const host = makeHost('void', { answer: async () => { await gate; return 'COMPACT: closed'; } });
  await host.emit('session_start');
  await host.turn(150_000);
  await until(() => host.asked.length === 1, 'question');
  await host.emit('input');
  assert.equal(host.asked[0].options.signal.aborted, true);
  release();
  await until(() => host.results().includes('judge:void'), 'void');
  await delay(20);
  assert.equal(host.compactions.length, 0);
});

test('quiet compaction retries once without asking again', async () => {
  const host = makeHost('retry', { answer: 'COMPACT: closed\nKEEP-42', compactErrors: ['overloaded'] });
  await host.emit('session_start');
  await host.turn(150_000);
  await until(() => host.results().includes('quiet'), 'retried compaction');
  assert.equal(host.asked.length, 1);
  assert.equal(host.compactions.length, 2);
  assert.match(host.compactions[1].customInstructions, /KEEP-42/);

  const final = makeHost('final', { answer: 'COMPACT: closed', compactErrors: ['Nothing to compact (session too small)'] });
  await final.emit('session_start');
  await final.turn(150_000);
  await until(() => final.results().includes('quiet:failed'), 'final failure');
  await delay(30);
  assert.equal(final.compactions.length, 1);
  assert.equal(await final.turn(151_000), undefined);
  await delay(30);
  assert.equal(final.asked.length, 1, 'asked again at a size that cannot be compacted');
  await final.turn(165_000);
  await until(() => final.asked.length === 2, 'question after 10K growth');
});

test('nothing is asked below the line, after Esc, with quietCompact off, in print mode or with a queued message', async () => {
  const cases = [
    [{}, (h) => h.turn(60_000)],
    [{}, async (h) => { await h.turn(150_000, { settle: false }); await h.emit('agent_settled', { aborted: true }); }],
    [{ config: { quietCompact: false } }, (h) => h.turn(150_000)],
    [{ mode: 'print' }, (h) => h.turn(150_000)],
    [{}, (h) => { h.queued = true; return h.turn(150_000); }],
  ];
  for (const [options, act] of cases) {
    const host = makeHost('silent', options);
    await host.emit('session_start');
    await act(host);
    await delay(40);
    assert.equal(host.asked.length, 0);
  }
});

test('steer: one line in the tool result, repeated after 5% growth, none while a request is queued', async () => {
  const host = makeHost('steer');
  await host.emit('session_start');
  await host.turn(100_000, { settle: false });
  assert.equal(await host.toolResult(), undefined);
  host.tokens = 170_000;
  const steered = await host.toolResult();
  assert.equal(steered.content[0].text, 'data');
  assert.match(steered.content[1].text, /next safe step.*You judge the moment/);
  host.tokens = 200_000;
  assert.equal(await host.toolResult(), undefined);
  host.tokens = 220_000;
  assert.ok(await host.toolResult());
  await host.call(HANDOFF);
  host.tokens = 400_000;
  assert.equal(await host.toolResult(), undefined);
});

test('compact_now: refused below the floor, else compacts after the turn and resumes', async () => {
  const host = makeHost('flow');
  await host.emit('session_start');
  await host.turn(50_000, { settle: false });
  assert.match(await host.call(HANDOFF), /denied: context is 50k/);
  assert.match(await host.call({ ...HANDOFF, user_requested: true }), /user_requested counts only/);
  assert.match(await host.call({ node: 'n' }), /missing required field\(s\) next_step/);
  host.tokens = 90_000;
  assert.match(await host.call(HANDOFF), /scheduled/);
  assert.match(await host.call(HANDOFF), /already scheduled/);
  assert.match(fs.readFileSync(host.log().find((l) => l.result === 'queued').file, 'utf8'), /Handoff: tests green -> ship/);
  assert.equal(host.compactions.length, 0);
  await host.emit('agent_settled', { aborted: false });
  await until(() => host.sent.length === 1, 'continuation');
  assert.match(host.compactions[0].customInstructions, /Handoff: tests green -> ship/);
  assert.equal(host.replaced, undefined);
  assert.deepEqual(host.sent[0].options, { deliverAs: 'followUp', triggerTurn: true });
  assert.match(host.sent[0].message.content, /next: open the MR/);
  assert.match(host.sent[0].message.content, /不要 git push/);
  assert.equal(host.asked.length, 0);
});

test('compact_now below the floor is accepted when the user asked for it', async () => {
  const host = makeHost('asked');
  host.branch.push({ type: 'message', message: { role: 'user', content: 'please compact now' } });
  await host.emit('session_start');
  await host.turn(50_000, { settle: false });
  assert.match(await host.call({ ...HANDOFF, user_requested: true }), /scheduled/);
});

test('compact_now: stale after more than three tool calls, dropped on Esc, retried on a passing error', async () => {
  const stale = makeHost('stale');
  await stale.emit('session_start');
  await stale.turn(90_000, { settle: false });
  await stale.call(HANDOFF);
  for (let i = 0; i < 3; i += 1) assert.equal(await stale.toolResult(), undefined);
  assert.match((await stale.toolResult()).content[1].text, /expired/);

  const aborted = makeHost('aborted');
  await aborted.emit('session_start');
  await aborted.turn(90_000, { settle: false });
  await aborted.call(HANDOFF);
  await aborted.emit('agent_settled', { aborted: true });
  await delay(20);
  assert.equal(aborted.compactions.length, 0);

  const retried = makeHost('retried', { compactErrors: ['overloaded'] });
  await retried.emit('session_start');
  await retried.turn(90_000, { settle: false });
  await retried.call(HANDOFF);
  await retried.emit('agent_settled', { aborted: false });
  await until(() => retried.sent.length === 1, 'continuation after retry');
  assert.equal(retried.compactions.length, 2);
});

test('compact_now that finally fails resumes the task, unless the user spoke or cancelled', async () => {
  const run = async (name, error, spoke) => {
    const host = makeHost(name, { compactErrors: [error] });
    await host.emit('session_start');
    await host.turn(90_000, { settle: false });
    await host.call(HANDOFF);
    if (spoke) await host.emit('input');
    await host.emit('agent_settled', { aborted: false });
    await until(() => host.results().includes('failed'), 'failure');
    await delay(20);
    return host;
  };
  const resumed = await run('resumed', 'Nothing to compact (session too small)');
  assert.equal(resumed.sent.length, 1);
  assert.match(resumed.sent[0].message.content, /Nothing to compact[^]*Next step: open the MR/);
  assert.equal(resumed.sent[0].options.triggerTurn, true);
  assert.equal(await resumed.turn(91_000), undefined);

  assert.equal((await run('cancelled', 'Compaction cancelled')).sent.length, 0);
  const spoke = await run('spoke', 'Nothing to compact (session too small)', true);
  assert.equal(spoke.sent.length, 0);
  assert.match(await spoke.turn(91_000), /could not run/);
});

test('a compaction Pi runs first replaces the queued one; the work still resumes', async () => {
  const host = makeHost('preempted');
  await host.emit('session_start');
  await host.turn(90_000, { settle: false });
  await host.call(HANDOFF);
  await host.emit('session_compact', { reason: 'threshold' });
  await host.emit('agent_settled', { aborted: false });
  await until(() => host.sent.length === 1, 'continuation');
  assert.equal(host.compactions.length, 0);
});

test("Pi's own compactions are never cancelled or replaced", async () => {
  const host = makeHost('host', { config: { strategy: 'handoff' } });
  await host.emit('session_start');
  await host.turn(90_000, { settle: false });
  await host.call(HANDOFF);
  assert.equal(await host.emit('session_before_compact', { reason: 'threshold', preparation: { firstKeptEntryId: 'e', tokensBefore: 1 } }), undefined);
});

test('strategy handoff: the handoff is the summary', async () => {
  const host = makeHost('strategy', { config: { strategy: 'handoff' } });
  await host.emit('session_start');
  await host.turn(90_000, { settle: false });
  await host.call(HANDOFF);
  await host.emit('agent_settled', { aborted: false });
  await until(() => host.sent.length === 1, 'continuation');
  assert.match(host.replaced.summary, /Handoff: tests green -> ship/);
  assert.equal(host.replaced.firstKeptEntryId, 'e1');
});

test('/self-compact shows the lines; "now" compacts without a question or a prompt', async () => {
  const host = makeHost('command');
  await host.emit('session_start');
  await host.turn(50_000);
  const { handler } = host.commands.get('self-compact');
  await handler('', host.ctx);
  assert.match(host.notices.at(-1), /50k \/ 1\.0M.*\n.*quiet/);
  await handler('now', host.ctx);
  assert.equal(host.compactions.length, 1);
  assert.equal(host.asked.length, 0);
  assert.equal(host.sent.length, 0);
});

test('status footer and recall tool', async () => {
  const host = makeHost('status');
  await host.emit('session_start');
  assert.match(host.statuses.at(-1), /to quiet line/);
  await host.turn(150_000, { settle: false });
  assert.match(host.statuses.at(-1), /15%, compacts when quiet/);
  const found = await host.tools.get('self_compact_recall').execute('r', { query: 'hello' }, undefined, undefined, host.ctx);
  assert.match(found.content[0].text, /hello there/);
});

test('disabled and subagent sessions stay untouched', async () => {
  const off = makeHost('off', { config: { enabled: false } });
  await off.emit('session_start');
  assert.deepEqual(off.active, ['read', 'bash']);
  process.env.PI_SUBAGENT_CHILD = '1';
  try {
    const child = makeHost('child');
    assert.equal(child.tools.size, 0);
    assert.equal(child.commands.size, 0);
  } finally {
    delete process.env.PI_SUBAGENT_CHILD;
  }
});
