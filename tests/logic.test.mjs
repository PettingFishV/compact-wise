import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveConfig } from '../lib/config.js';
import { breakEven, evaluate, k, learnP, nudgeLevel, pickP, thresholds } from '../lib/gate.js';
import { addPSample, loadProfile, updateProfile } from '../lib/profile.js';
import {
  buildContinuation, dominantLang, endsWithQuestion, mergeLanguage, normalizeHandoff, parseSkipReason, renderHandoff,
} from '../lib/handoff.js';
import { detectNode, tierSkills, touchedPaths } from '../lib/triggers.js';
import { strings } from '../lib/strings.js';
import { apply, collectRecallRecords, fmtTokens, loadConfig, pruneToolResults, searchRecall, userAskedToCompact } from '../extensions/self-compact.js';

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `pi-self-compact-${name}-`));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// ---- gate ----

test('break-even tiers match the documented 1M-window table', () => {
  const config = resolveConfig({});
  const t = thresholds(60_000, 1_000_000, config);
  assert.equal(k(t.cold), '85k');
  assert.equal(k(t.floor), '99k');
  assert.equal(k(t.node), '143k');
  assert.equal(k(t.work), '167k');
  assert.equal(k(t.urgent), '350k');
  assert.equal(t.heavy, false);
  assert.ok(breakEven(20, 60_000, config) < breakEven(10, 60_000, config));
});

test('evaluate denies below floor, allows above, and has a lower cold tier', () => {
  const config = resolveConfig({});
  const t = thresholds(60_000, 1_000_000, config);
  const below = { used: 50_000, window: 1_000_000, pct: 0.05 };
  const mid = { used: 90_000, window: 1_000_000, pct: 0.09 };
  const above = { used: 150_000, window: 1_000_000, pct: 0.15 };
  assert.equal(evaluate(below, t, true, 'en').ok, false);
  assert.equal(evaluate(mid, t, true, 'en').ok, false);
  assert.equal(evaluate(mid, t, true, 'en', { cold: true }).ok, true);
  assert.equal(evaluate(above, t, true, 'en').ok, true);
  assert.equal(evaluate(above, t, false, 'en').ok, false);
  assert.match(evaluate(below, t, true, 'zh').detail, /回本门槛/);
});

test('nudgeLevel fires from node tier and escalates once at urgent', () => {
  const config = resolveConfig({});
  const t = thresholds(60_000, 1_000_000, config);
  assert.equal(nudgeLevel(100_000, undefined, t, 50_000), 'none');
  assert.equal(nudgeLevel(150_000, undefined, t, 50_000), 'soft');
  assert.equal(nudgeLevel(160_000, 150_000, t, 50_000), 'none');
  assert.equal(nudgeLevel(360_000, undefined, t, 50_000), 'urgent');
  assert.equal(nudgeLevel(360_000, 340_000, t, 50_000), 'urgent');
  assert.equal(nudgeLevel(380_000, 350_000, t, 50_000), 'none');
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

test('pickP prefers session sample, then trusted project, global, baseline', () => {
  const profile = { byProject: { '/p': { p: 70_000, n: 3 } }, global: { p: 80_000, n: 5 }, skills: {} };
  assert.equal(pickP(profile, '/p', 55_000, 10_000), 55_000);
  assert.equal(pickP(profile, '/p', undefined, 10_000), 70_000);
  assert.equal(pickP(profile, '/other', undefined, 10_000), 80_000);
  assert.equal(pickP({ byProject: {}, skills: {} }, '/x', undefined, 20_000), 45_000);
  assert.equal(pickP(undefined, '/x'), 90_000);
});

test('config validation rejects garbage and merges partial settings', () => {
  const cfg = resolveConfig({ floorCalls: 5, language: 'zh', unknown: true });
  assert.equal(cfg.floorCalls, 5);
  assert.equal(cfg.enabled, true);
  assert.throws(() => resolveConfig({ floorCalls: 1 }), TypeError);
  assert.throws(() => resolveConfig({ cacheReadRatio: 0 }), TypeError);
  assert.throws(() => resolveConfig({ autoNodes: 'yes' }), TypeError);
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
  const cont = buildContinuation(handoff, { beforePct: 20, afterPct: 5, file: 'C:/x/handoff.md', dropped: 150000, language: 'zh' });
  assert.match(cont, /上下文已压缩（20% -> 5%/);
  assert.match(cont, /下一步: open the MR/);
  assert.match(cont, /常驻指令（原文）：/);
  assert.match(cont, /待处理（原文）：/);
});

test('language helpers detect prose, questions, skip reasons and merge rules', () => {
  assert.equal(dominantLang('好的，完成了。'), 'zh');
  assert.equal(dominantLang('All done, run `npm test` now.'), 'en');
  assert.equal(endsWithQuestion('Done.\n\n需要我继续吗？'), true);
  assert.equal(endsWithQuestion('Done.'), false);
  assert.equal(parseSkipReason('skip: waiting for the user reply'), 'waiting for the user reply');
  assert.equal(parseSkipReason('nothing to skip'), undefined);
  const merged = mergeLanguage(undefined, undefined, 'zh', 'en');
  assert.deepEqual(merged, { chat: 'Chinese', outputs: [], source: 'detected' });
  assert.equal(mergeLanguage({ chat: 'English', outputs: [] }, { chat: 'Chinese', outputs: ['commits in English'] }, 'en', 'en').source, 'tool');
});

test('userAskedToCompact accepts requests and rejects negations or questions', () => {
  assert.equal(userAskedToCompact('请压缩一下上下文。'), true);
  assert.equal(userAskedToCompact('请 compact now'), true);
  assert.equal(userAskedToCompact('不要压缩，继续'), false);
  assert.equal(userAskedToCompact('why did you compact?'), false);
  assert.equal(userAskedToCompact('继续'), false);
});

// ---- triggers & profile ----

test('detectNode understands Pi tool names and path fields', () => {
  assert.deepEqual(detectNode('bash', { command: 'git tag v1' }), { kind: 'tag', strength: 'strong' });
  assert.deepEqual(detectNode('bash', { command: 'npm test' }), { kind: 'tests', strength: 'weak' });
  assert.deepEqual(detectNode('write', { path: 'docs/plans/x.md' }), { kind: 'spec-plan', strength: 'strong' });
  assert.deepEqual(detectNode('write', { path: 'notes/handoff-1.md' }), { kind: 'handoff', strength: 'strong' });
  assert.deepEqual(detectNode('write', { path: 'README.md' }), { kind: 'doc-written', strength: 'weak' });
  assert.deepEqual(detectNode('subagent', { task: 'x' }), { kind: 'agent-done', strength: 'weak' });
  assert.equal(detectNode('read', { path: 'a.txt' }), undefined);
  assert.equal(detectNode('bash', { command: 'npm test' }, { isError: true }), undefined);
  assert.deepEqual(touchedPaths('read', { path: 'src/a.js' }), [{ path: 'src/a.js', file: true }]);
});

test('tierSkills splits keep/drop/hot/done', () => {
  const skills = new Map([
    ['alpha', { name: 'alpha', lastUse: 10 }],
    ['beta', { name: 'beta', lastUse: 0 }],
    ['gamma', { name: 'gamma', lastUse: 10 }],
  ]);
  const { hot, done } = tierSkills(skills.values(), { keep: ['alpha'], drop: ['gamma'], now: 12, priors: {}, hotWindow: 5 });
  assert.deepEqual(hot.map((s) => s.name), ['alpha']);
  assert.deepEqual(done.map((s) => s.name), ['gamma']);
});

test('profile updates fold P samples per project and globally', () => {
  const dir = tmp('profile');
  const file = path.join(dir, 'profile.json');
  updateProfile(file, (p) => addPSample(p, '/proj', 30_000));
  const loaded = loadProfile(file);
  assert.equal(loaded.byProject['/proj'].n, 1);
  assert.equal(loaded.global.p, 30_000);
});

// ---- extension integration against a fake Pi host ----

function makeFakePi() {
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  const sent = [];
  let activeTools = ['read', 'bash'];
  const pi = {
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
      return () => {};
    },
    registerTool(def) {
      tools.set(def.name, def);
    },
    registerCommand(name, options) {
      commands.set(name, options);
    },
    sendMessage(message, options) {
      sent.push({ message, options });
    },
    getActiveTools() {
      return [...activeTools];
    },
    setActiveTools(names) {
      activeTools = [...names];
    },
  };
  const emit = async (event, payload = {}) => {
    for (const handler of handlers.get(event) ?? []) {
      const result = await handler({ type: event, ...payload }, ctx);
      if (result !== undefined) return result;
    }
    return undefined;
  };
  const branch = [{ type: 'message', message: { role: 'user', content: 'hello there' } }];
  let usage = { tokens: 1000, contextWindow: 1_000_000, percent: 0.1 };
  let idle = true;
  const compactions = [];
  const statuses = [];
  const ctx = {
    mode: 'rpc',
    cwd: null,
    hasUI: true,
    ui: {
      setStatus(key, text) {
        statuses.push({ key, text });
      },
    },
    model: { contextWindow: 1_000_000 },
    sessionManager: {
      getSessionId: () => ctx.sessionId,
      getCwd: () => ctx.cwd,
      getBranch: () => branch,
      getEntries: () => ctx.entries ?? branch,
      buildSessionProjection: () => ({ messages: [], entries: [], thinkingLevel: 'high', model: null }),
    },
    getContextUsage: () => usage,
    isIdle: () => idle,
    compact(options) {
      compactions.push(options);
      setTimeout(() => {
        options.onComplete?.({
          summary: 'MOCK-SUMMARY',
          firstKeptEntryId: 'e1',
          tokensBefore: 60_000,
          estimatedTokensAfter: 30_000,
        });
      }, 0);
    },
    sessionId: 's1',
    entries: undefined,
    setUsage(next) {
      usage = next;
    },
    setIdle(next) {
      idle = next;
    },
    branch,
  };
  const getActiveTools = () => [...activeTools];
  return { pi, emit, tools, commands, sent, ctx, compactions, statuses, getActiveTools };
}

function setupFakeHost(name, extraConfig = {}) {
  const home = tmp(name);
  const dataDir = path.join(home, 'data');
  const agentDir = path.join(home, 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  nodeEnvSet('PI_CODING_AGENT_DIR', agentDir);
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({
    selfCompact: { language: 'en', dataDir, debounceMs: 0, idlePollMs: 10, retryDelayMs: 0, ...extraConfig },
  }), 'utf8');
  const fake = makeFakePi();
  fake.ctx.cwd = home;
  const api = apply(fake.pi);
  return { home, dataDir, agentDir, api, ...fake };
}

function nodeEnvSet(key, value) {
  process.env[key] = value;
}

test('end-to-end: gate, queue, compaction, P learning and continuation', async () => {
  const host = setupFakeHost('flow');
  await host.emit('session_start', { reason: 'startup' });
  assert.equal(host.tools.has('compact_now'), true);
  assert.equal(host.tools.has('self_compact_recall'), true);
  // A reload into an already-bound session leaves new tools inactive; session_start adds them.
  assert.equal(host.getActiveTools().includes('compact_now'), true);
  assert.equal(host.getActiveTools().includes('self_compact_recall'), true);
  assert.equal(host.getActiveTools().includes('read'), true);
  assert.match(host.tools.get('compact_now').description, /Compact your own context at a task node/);
  const logFile = path.join(host.dataDir, 'log.jsonl');
  assert.equal(readJsonl(logFile).at(-1).result, 'armed');

  // First measurement establishes the baseline; below floor, tool is denied.
  await host.emit('before_agent_start', { messageType: 'user', prompt: 'hello there', systemPromptOptions: { skills: [] } });
  await host.emit('context', { messages: [] });
  host.ctx.setUsage({ tokens: 2000, contextWindow: 1_000_000, percent: 0.2 });
  const tool = host.tools.get('compact_now');
  const denied = await tool.execute('call-1', { node: 'n', next_step: 'go' }, undefined, undefined, host.ctx);
  assert.match(denied.content[0].text, /denied/);
  assert.equal(readJsonl(logFile).at(-1).result, 'denied:below-floor');

  // Above the floor the request queues.
  host.ctx.setUsage({ tokens: 60_000, contextWindow: 1_000_000, percent: 6 });
  const ok = await tool.execute('call-2', {
    node: 'tests green -> ship',
    next_step: 'open the MR',
    standing_orders: ['不要 git push'],
    pending: ['CI wait'],
    language: { chat: 'Chinese' },
  }, undefined, undefined, host.ctx);
  assert.match(ok.content[0].text, /scheduled/);
  const afterQueue = readJsonl(logFile);
  assert.equal(afterQueue.at(-1).result, 'queued');
  assert.ok(fs.existsSync(afterQueue.at(-1).file));
  assert.match(fs.readFileSync(afterQueue.at(-1).file, 'utf8'), /Handoff: tests green -> ship/);

  // Turn end: agent settles idle, compaction runs with the handoff instructions, then continuation.
  await host.emit('agent_settled', { aborted: false });
  await delay(40);
  assert.equal(host.compactions.length, 1);
  assert.match(host.compactions[0].customInstructions, /Handoff: tests green -> ship/);
  const done = readJsonl(logFile).find((l) => l.result === 'done');
  assert.ok(done);
  assert.equal(done.beforePct, 6);
  assert.equal(done.afterPct, 3);
  assert.equal(done.dropped, 30_000);
  assert.equal(readJsonl(logFile).some((l) => l.result === 'p-sample' && l.pSample === 30_000), true);
  assert.equal(host.sent.length, 1);
  assert.equal(host.sent[0].message.customType, 'self-compact-continuation');
  assert.equal(host.sent[0].options.triggerTurn, true);
  assert.match(host.sent[0].message.content, /next: open the MR/);
  assert.match(host.sent[0].message.content, /不要 git push/);
  assert.equal(readJsonl(logFile).some((l) => l.result === 'continued'), true);
  const profile = loadProfile(path.join(host.dataDir, 'profile.json'));
  assert.equal(profile.global.p, 30_000);
});

test('stale queued request is dropped after more than three tool calls', async () => {
  const host = setupFakeHost('stale', { debounceMs: 600_000, maxIdleWaitMs: 600_000 });
  await host.emit('session_start', { reason: 'startup' });
  await host.emit('before_agent_start', { messageType: 'user', prompt: 'hello', systemPromptOptions: { skills: [] } });
  await host.emit('context', { messages: [] });
  host.ctx.setUsage({ tokens: 60_000, contextWindow: 1_000_000, percent: 6 });
  const tool = host.tools.get('compact_now');
  await tool.execute('c1', { node: 'n', next_step: 'go' }, undefined, undefined, host.ctx);
  for (let i = 0; i < 4; i += 1) {
    await host.emit('tool_result', { toolName: 'read', input: { path: 'a.txt' }, isError: false });
  }
  const log = readJsonl(path.join(host.dataDir, 'log.jsonl'));
  assert.equal(log.some((l) => l.result === 'stale'), true);
  const afterStale = await tool.execute('c2', { node: 'n2', next_step: 'go' }, undefined, undefined, host.ctx);
  assert.match(afterStale.content[0].text, /scheduled/);
});

test('self-check triggers after a work turn and records a skip', async () => {
  const host = setupFakeHost('check', { debounceMs: 0, idlePollMs: 10, turnEndCheck: true });
  await host.emit('session_start', { reason: 'startup' });
  await host.emit('before_agent_start', { messageType: 'user', prompt: 'do the work', systemPromptOptions: { skills: [] } });
  await host.emit('context', { messages: [] });
  host.ctx.setUsage({ tokens: 1000, contextWindow: 1_000_000, percent: 0.1 });
  // Two tool calls in the turn, context now in the work tier.
  host.ctx.setUsage({ tokens: 90_000, contextWindow: 1_000_000, percent: 9 });
  await host.emit('tool_result', { toolName: 'read', input: { path: 'a.txt' }, isError: false });
  await host.emit('tool_result', { toolName: 'read', input: { path: 'b.txt' }, isError: false });
  await host.emit('agent_settled', { aborted: false });
  await delay(30);
  const logFile = path.join(host.dataDir, 'log.jsonl');
  assert.equal(readJsonl(logFile).some((l) => l.result === 'self-check'), true);
  assert.equal(host.sent.at(-1).message.customType, 'self-compact-check');

  // The check run answers skip: ...
  host.ctx.branch.push({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'skip: waiting for user reply' }] } });
  await host.emit('before_agent_start', { messageType: 'custom', message: { customType: 'self-compact-check' }, systemPromptOptions: { skills: [] } });
  await host.emit('agent_settled', { aborted: false });
  await delay(20);
  const declined = readJsonl(logFile).find((l) => l.result === 'self-check:declined');
  assert.ok(declined);
  assert.equal(declined.reason, 'waiting for user reply');
});

test('loadConfig merges project settings over global', () => {
  const home = tmp('cfg');
  const agentDir = path.join(home, 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({ selfCompact: { floorCalls: 12 } }), 'utf8');
  fs.mkdirSync(path.join(home, '.pi'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'settings.json'), JSON.stringify({ selfCompact: { language: 'zh' } }), 'utf8');
  assert.deepEqual(loadConfig(home, agentDir), { floorCalls: 12, language: 'zh' });
});

test('k() formatting', () => {
  assert.equal(k(145_000), '145k');
});

test('fmtTokens formats compact labels', () => {
  assert.equal(fmtTokens(999), '999');
  assert.equal(fmtTokens(620_000), '620k');
  assert.equal(fmtTokens(1_250_000), '1.3M');
});

test('config validates strategy and new knobs', () => {
  const cfg = resolveConfig({ strategy: 'handoff', hardBlock: false, pruneKeepRecent: 2 });
  assert.equal(cfg.strategy, 'handoff');
  assert.equal(cfg.hardBlock, false);
  assert.equal(cfg.pruneKeepRecent, 2);
  assert.throws(() => resolveConfig({ strategy: 'magic' }), TypeError);
  assert.throws(() => resolveConfig({ pruneKeepRecent: -1 }), TypeError);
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

test('pruneToolResults keeps recent, error and small results, stubs large old ones', () => {
  const cfg = resolveConfig({ pruneKeepRecent: 2, pruneMinChars: 100 });
  const big = 'x'.repeat(500);
  const messages = [
    { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: big }], isError: false },
    { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: big }], isError: true },
    { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: 'small' }], isError: false },
    { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: big }], isError: false },
    { role: 'toolResult', toolName: 'read', content: [{ type: 'text', text: big }], isError: false },
    { role: 'user', content: 'hi' },
  ];
  const res = pruneToolResults(messages, cfg);
  assert.equal(res.pruned, 1);
  assert.equal(res.chars, 500);
  assert.match(res.messages[0].content[0].text, /self-compact pruned/);
  assert.match(res.messages[1].content[0].text, /^x+$/); // error stays intact
  assert.match(res.messages[3].content[0].text, /^x+$/); // recent stay intact
});

test('hardBlock blocks other tools at the urgent tier and while a compaction is pending', async () => {
  const host = setupFakeHost('hardblock', { debounceMs: 600_000, maxIdleWaitMs: 600_000 });
  await host.emit('session_start', { reason: 'startup' });
  host.ctx.setUsage({ tokens: 50_000, contextWindow: 1_000_000, percent: 5 });
  assert.equal(await host.emit('tool_call', { toolName: 'bash', input: { command: 'ls' }, toolCallId: 't1' }), undefined);
  host.ctx.setUsage({ tokens: 400_000, contextWindow: 1_000_000, percent: 40 });
  const blocked = await host.emit('tool_call', { toolName: 'bash', input: { command: 'ls' }, toolCallId: 't2' });
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /compact_now/);
  assert.equal(await host.emit('tool_call', { toolName: 'compact_now', input: {}, toolCallId: 't3' }), undefined);
  // A pending request also blocks other tools until the turn ends.
  await host.emit('before_agent_start', { messageType: 'user', prompt: 'go', systemPromptOptions: { skills: [] } });
  await host.tools.get('compact_now').execute('c1', { node: 'n', next_step: 'go' }, undefined, undefined, host.ctx);
  const pendingBlock = await host.emit('tool_call', { toolName: 'read', input: { path: 'a' }, toolCallId: 't4' });
  assert.equal(pendingBlock.block, true);
  assert.match(pendingBlock.reason, /scheduled/);
});

test('pruned results stay pruned after usage drops, and grow only past the node tier', async () => {
  const host = setupFakeHost('prune-sticky', { pruneMinChars: 100 });
  await host.emit('session_start', { reason: 'startup' });
  const result = (i) => ({ role: 'toolResult', toolCallId: `c${i}`, toolName: 'bash', content: [{ type: 'text', text: 'y'.repeat(500) }], isError: false });
  const stubs = (out) => (out?.messages ?? []).filter((m) => /self-compact pruned/.test(m.content?.[0]?.text ?? '')).map((m) => m.toolCallId);
  host.ctx.setUsage({ tokens: 250_000, contextWindow: 1_000_000, percent: 25 });
  assert.deepEqual(stubs(await host.emit('context', { messages: [0, 1, 2, 3, 4, 5].map(result) })), ['c0', 'c1']);
  host.ctx.setUsage({ tokens: 60_000, contextWindow: 1_000_000, percent: 6 });
  assert.deepEqual(stubs(await host.emit('context', { messages: [0, 1, 2, 3, 4, 5, 6].map(result) })), ['c0', 'c1']);
  host.ctx.setUsage({ tokens: 250_000, contextWindow: 1_000_000, percent: 25 });
  assert.deepEqual(stubs(await host.emit('context', { messages: [0, 1, 2, 3, 4, 5, 6].map(result) })), ['c0', 'c1', 'c2']);
  await host.emit('session_compact', { reason: 'manual' });
  host.ctx.setUsage({ tokens: 60_000, contextWindow: 1_000_000, percent: 6 });
  assert.deepEqual(stubs(await host.emit('context', { messages: [0, 1, 2, 3, 4, 5, 6].map(result) })), []);
});

test('compact_now is accepted after a hard block even when usage reads below the floor', async () => {
  const host = setupFakeHost('hardblock-escape', { debounceMs: 600_000, maxIdleWaitMs: 600_000 });
  await host.emit('session_start', { reason: 'startup' });
  await host.emit('before_agent_start', { messageType: 'user', prompt: 'go', systemPromptOptions: { skills: [] } });
  const compact = (id) => host.tools.get('compact_now').execute(id, { node: 'n', next_step: 'go' }, undefined, undefined, host.ctx);
  host.ctx.setUsage({ tokens: 30_000, contextWindow: 1_000_000, percent: 3 });
  await compact('c1');
  assert.equal(host.api.queued.get('s1'), undefined);
  host.ctx.setUsage({ tokens: 400_000, contextWindow: 1_000_000, percent: 40 });
  assert.equal((await host.emit('tool_call', { toolName: 'bash', input: {}, toolCallId: 't1' })).block, true);
  host.ctx.setUsage({ tokens: 30_000, contextWindow: 1_000_000, percent: 3 });
  await compact('c2');
  assert.ok(host.api.queued.get('s1'));
  assert.equal(readJsonl(path.join(host.dataDir, 'log.jsonl')).some((l) => l.result === 'gate:hard-block'), true);
});

test('strategy handoff answers session_before_compact with the handoff document as the summary', async () => {
  const host = setupFakeHost('handoff', { strategy: 'handoff', debounceMs: 600_000, maxIdleWaitMs: 600_000 });
  await host.emit('session_start', { reason: 'startup' });
  await host.emit('before_agent_start', { messageType: 'user', prompt: 'hello', systemPromptOptions: { skills: [] } });
  await host.emit('context', { messages: [] });
  host.ctx.setUsage({ tokens: 60_000, contextWindow: 1_000_000, percent: 6 });
  await host.tools.get('compact_now').execute('c1', { node: 'milestone x', next_step: 'go' }, undefined, undefined, host.ctx);
  const request = host.api.queued.get('s1');
  assert.equal(request.strategy, 'handoff');
  request.fulfilled = true; // as if runCompaction had started
  const result = await host.emit('session_before_compact', {
    reason: 'manual',
    willRetry: false,
    preparation: { firstKeptEntryId: 'entry-1', tokensBefore: 60_000 },
  });
  assert.ok(result?.compaction);
  assert.equal(result.compaction.firstKeptEntryId, 'entry-1');
  assert.equal(result.compaction.tokensBefore, 60_000);
  assert.match(result.compaction.summary, /Handoff: milestone x/);
  assert.equal(readJsonl(path.join(host.dataDir, 'log.jsonl')).some((l) => l.result === 'handoff-summary'), true);
});

test('context prunes old large tool results past the node tier and reports footer status', async () => {
  const host = setupFakeHost('prune', { pruneMinChars: 100 });
  await host.emit('session_start', { reason: 'startup' });
  assert.equal(host.statuses.some((s) => s.key === 'self-compact' && s.text.startsWith('🗜️')), true);
  host.ctx.setUsage({ tokens: 250_000, contextWindow: 1_000_000, percent: 25 });
  const big = 'y'.repeat(500);
  const messages = Array.from({ length: 6 }, () => ({ role: 'toolResult', toolName: 'bash', content: [{ type: 'text', text: big }], isError: false }));
  const out = await host.emit('context', { messages });
  assert.ok(out?.messages);
  const toolMsgs = out.messages.filter((m) => m.role === 'toolResult');
  assert.equal(toolMsgs.length, 6);
  assert.match(toolMsgs[0].content[0].text, /self-compact pruned/);
  assert.match(toolMsgs[1].content[0].text, /self-compact pruned/);
  assert.match(toolMsgs[5].content[0].text, /^y+$/);
  assert.equal(readJsonl(path.join(host.dataDir, 'log.jsonl')).some((l) => l.result === 'prune' && l.count === 2), true);
  assert.equal(host.statuses.at(-1).text.includes('due'), true);
});

test('self_compact_recall tool reads raw entries through the session manager', async () => {
  const host = setupFakeHost('recall');
  await host.emit('session_start', { reason: 'startup' });
  host.ctx.entries = [
    { id: 'a1', timestamp: 't1', type: 'message', message: { role: 'user', content: 'cache MIGRATE_TOKEN_42' } },
    { id: 'a2', timestamp: 't2', type: 'compaction', summary: 'folded summary' },
  ];
  const recall = host.tools.get('self_compact_recall');
  const res = await recall.execute('r1', { query: 'MIGRATE_TOKEN' }, undefined, undefined, host.ctx);
  assert.match(res.content[0].text, /entry a1/);
});

test('/self-compact now queues and compacts without the model picking the tool', async () => {
  const host = setupFakeHost('manual');
  await host.emit('session_start', { reason: 'startup' });
  const cmd = host.commands.get('self-compact');
  assert.ok(cmd?.handler);
  host.ctx.setUsage({ tokens: 60_000, contextWindow: 1_000_000, percent: 6 });
  await cmd.handler('now manual milestone', host.ctx);
  const request = host.api.queued.get('s1');
  assert.ok(request);
  assert.equal(request.handoff.node, 'manual milestone');
  assert.equal(request.userRequested, true);
  const logFile = path.join(host.dataDir, 'log.jsonl');
  assert.equal(readJsonl(logFile).at(-1).result, 'queued');
  assert.equal(readJsonl(logFile).at(-1).manual, true);
  await host.emit('agent_settled', { aborted: false });
  await delay(40);
  assert.equal(readJsonl(logFile).some((l) => l.result === 'done'), true);
  assert.equal(host.sent.at(-1).message.customType, 'self-compact-continuation');
});

test('trigger.json written by a file tool queues a compaction without the tool being callable', async () => {
  const host = setupFakeHost('trigger');
  await host.emit('session_start', { reason: 'startup' });
  await host.emit('before_agent_start', { messageType: 'user', prompt: 'trigger now', systemPromptOptions: { skills: [] } });
  host.ctx.setUsage({ tokens: 60_000, contextWindow: 1_000_000, percent: 6 });
  const trig = path.join(host.dataDir, 'trigger.json');
  fs.writeFileSync(trig, JSON.stringify({ node: 'chat-triggered milestone', next_step: 'reply CONTINUATION-OK' }), 'utf8');
  await host.emit('tool_result', { toolName: 'write', input: { path: trig }, isError: false });
  assert.equal(fs.existsSync(trig), false);
  const request = host.api.queued.get('s1');
  assert.ok(request);
  assert.equal(request.handoff.node, 'chat-triggered milestone');
  assert.equal(request.handoff.next_step, 'reply CONTINUATION-OK');
  const log = readJsonl(path.join(host.dataDir, 'log.jsonl'));
  assert.equal(log.some((l) => l.result === 'trigger'), true);
  assert.equal(log.some((l) => l.result === 'queued' && l.manual === true), true);
  await host.emit('agent_settled', { aborted: false });
  await delay(40);
  assert.equal(readJsonl(path.join(host.dataDir, 'log.jsonl')).some((l) => l.result === 'done'), true);
  assert.equal(host.sent.at(-1).message.customType, 'self-compact-continuation');
  assert.match(host.sent.at(-1).message.content, /reply CONTINUATION-OK/);
});
