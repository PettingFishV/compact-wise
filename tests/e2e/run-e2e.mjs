/**
 * End-to-end run for pi-self-compact against a real Pi process in RPC mode.
 * Runs two scenarios: strategy=summary (summarizer + handoff instructions) and
 * strategy=handoff (handoff document used as the compaction summary, no LLM call).
 *
 *   temp agent dir + project, local package loaded through settings.json
 *   scripted OpenAI-compatible mock provider (no real model needed)
 *   prompt 1 builds a large context, prompt 2 triggers compact_now above the
 *   floor, prompt 3 exercises self_compact_recall on pre-compaction history.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockServer } from './mock-openai.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_DIR = path.resolve(__dirname, '..', '..');
const TAIL = 6000;

function piCli() {
  const candidates = [
    process.env.PI_CLI,
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js') : undefined,
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return { cmd: process.execPath, prefix: [c] };
  return { cmd: process.platform === 'win32' ? 'pi.cmd' : 'pi', prefix: [] };
}

const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const tail = (text) => (text.length > TAIL ? text.slice(-TAIL) : text);

async function waitForEvent(state, predicate, label, ms = 90_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const hit = state.events.find(predicate);
    if (hit) return hit;
    if (state.exited) throw new Error(`pi exited before ${label}: code=${state.exitCode} signal=${state.exitSignal}\n${tail(state.stderr)}`);
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const issue = (state, command) => state.child.stdin.write(`${JSON.stringify(command)}\n`);

async function runScenario(strategy) {
  const mock = await startMockServer();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `pi-self-compact-e2e-${strategy}-`));
  const agentDir = path.join(root, 'agent');
  const workDir = path.join(root, 'work');
  const sessionDir = path.join(root, 'sessions');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({
    providers: {
      mock: {
        baseUrl: `http://127.0.0.1:${mock.port}/v1`,
        api: 'openai-completions',
        apiKey: 'mock',
        models: [{ id: 'mock-model', name: 'Mock Model', contextWindow: 1_000_000, maxTokens: 8_192, reasoning: false }],
      },
    },
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({
    packages: [PACKAGE_DIR.replace(/\//g, '\\')],
    selfCompact: { language: 'en', dataDir, debounceMs: 150, idlePollMs: 50, retryDelayMs: 200, strategy: strategy === 'auto' ? 'summary' : strategy },
  }, null, 2), 'utf8');

  const cli = piCli();
  const args = [
    ...cli.prefix,
    '--mode', 'rpc',
    '--agent-dir', agentDir,
    '--session-dir', sessionDir,
    '--provider', 'mock',
    '--model', 'mock-model',
    '--no-mcp',
  ];
  const child = spawn(cli.cmd, args, {
    cwd: workDir,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SUBAGENT_CHILD: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: process.platform === 'win32' && cli.cmd.endsWith('.cmd'),
  });
  const state = { child, events: [], stderr: '', exited: false, exitCode: null, exitSignal: null };
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    for (;;) {
      const nl = buf.indexOf('\n');
      if (nl < 0) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const record = JSON.parse(line);
        state.events.push(record);
        if (process.env.E2E_VERBOSE) console.log('[event]', line.slice(0, 300));
      } catch {
        console.log('[stdout]', line.slice(0, 300));
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  child.on('exit', (code, signal) => { state.exited = true; state.exitCode = code; state.exitSignal = signal; });
  child.on('error', (err) => { state.stderr += `\nspawn error: ${err.message}`; state.exited = true; });

  console.log(`\n[e2e:${strategy}] root=${root}`);
  try {
    // Ready handshake.
    await issue(state, { id: 'init', type: 'get_state' });
    const ready = await waitForEvent(state, (e) => e.type === 'response' && e.id === 'init', 'get_state response', 60_000);
    if (ready.success === false) throw new Error(`get_state failed: ${JSON.stringify(ready)}`);

    let compactEnd;
    let recallEnd;
    if (strategy === 'auto') {
      // Filler prompt gives Pi real session content to compact (the mock's usage numbers alone are not enough).
      await issue(state, { id: 'p0', type: 'prompt', message: 'E2E-FILLER: reply with the filler text only.' });
      await waitForEvent(state, (e) => e.type === 'agent_settled', 'agent_settled after filler prompt');
      // One long-task prompt; the milestone write (plans/auto-node.md) raises a strong node
      // signal, the turn-end self-check asks the model, the model calls compact_now.
      await issue(state, { id: 'p1', type: 'prompt', message: 'E2E-AUTO: do the long task and finish a milestone.' });
      compactEnd = await waitForEvent(state, (e) => e.type === 'compaction_end' && e.result && e.result.summary, 'compaction_end with summary');
      await waitForEvent(state, (e) => e.type === 'message_end' && JSON.stringify(e.message)?.includes('CONTINUATION-OK'), 'continuation assistant message');
      await waitForEvent(state, (e) => e.type === 'agent_settled' && state.events.indexOf(e) >= state.events.indexOf(compactEnd), 'agent_settled after continuation');
      await new Promise((r) => setTimeout(r, 400));
    } else {
      // Prompt 1: build a large context so Pi's compaction has a cut point.
      await issue(state, { id: 'p1', type: 'prompt', message: 'E2E-FILLER: reply with the filler text only.' });
      await waitForEvent(state, (e) => e.type === 'agent_settled', 'agent_settled after prompt 1');

      // Prompt 2: the model calls compact_now above the gate.
      await issue(state, { id: 'p2', type: 'prompt', message: 'E2E-TRIGGER: the milestone is done; call compact_now now.' });
      compactEnd = await waitForEvent(state, (e) => e.type === 'compaction_end' && e.result && e.result.summary, 'compaction_end with summary');
      await waitForEvent(state, (e) => e.type === 'message_end' && JSON.stringify(e.message)?.includes('CONTINUATION-OK'), 'continuation assistant message');
      await waitForEvent(state, (e) => e.type === 'agent_settled' && state.events.indexOf(e) >= state.events.indexOf(compactEnd), 'agent_settled after continuation');
      await new Promise((r) => setTimeout(r, 400));

      // Prompt 3: recall exact pre-compaction text through self_compact_recall.
      await issue(state, { id: 'p3', type: 'prompt', message: 'E2E-RECALL: find where E2E-FILLER appeared using self_compact_recall.' });
      recallEnd = await waitForEvent(
        state,
        (e) => e.type === 'tool_execution_end' && e.toolName === 'self_compact_recall',
        'self_compact_recall tool_execution_end',
      );
      await waitForEvent(state, (e) => e.type === 'message_end' && JSON.stringify(e.message)?.includes('RECALL-OK'), 'recall assistant message');
    }

    const problems = [];
    const summary = compactEnd.result.summary;
    const logFile = path.join(dataDir, 'log.jsonl');
    const log = readJsonl(logFile);
    const results = log.map((l) => l.result);
    for (const expected of ['armed', 'queued', 'host-compact', 'done', 'p-sample', 'continued']) {
      if (!results.includes(expected)) problems.push(`log.jsonl missing result "${expected}": ${JSON.stringify(results)}`);
    }
    if (strategy === 'handoff') {
      if (!results.includes('handoff-summary')) problems.push(`strategy handoff: no handoff-summary log (${JSON.stringify(results)})`);
      if (!summary.includes('Handoff: e2e milestone')) problems.push(`strategy handoff: summary not the handoff doc: ${summary.slice(0, 120)}`);
      if (mock.requests.some((r) => /checkpoint summary|concise checkpoint/i.test(JSON.stringify(r.body.messages ?? [])))) {
        problems.push('strategy handoff: a summarizer request was still sent');
      }
    } else {
      if (!summary.includes('MOCK-SUMMARY')) problems.push(`summary missing marker: ${summary.slice(0, 120)}`);
      const summaryReq = mock.requests.find((r) => JSON.stringify(r.body.messages ?? []).includes('This compaction was requested by the model at a task node'));
      if (!summaryReq) problems.push('summarization request did not carry the handoff as custom instructions');
    }
    const done = log.find((l) => l.result === 'done');
    if (!done || !(done.beforePct > 0) || !(done.dropped > 0)) problems.push(`bad done entry: ${JSON.stringify(done)}`);
    const pSample = log.find((l) => l.result === 'p-sample');
    if (!pSample || !(pSample.pSample > 0)) problems.push(`bad p-sample: ${JSON.stringify(pSample)}`);

    const handoffFiles = fs.existsSync(path.join(dataDir, 'handoff')) ? fs.readdirSync(path.join(dataDir, 'handoff')) : [];
    if (handoffFiles.length === 0) problems.push('no handoff file written');
    const handoffText = handoffFiles.length ? fs.readFileSync(path.join(dataDir, 'handoff', handoffFiles[0]), 'utf8') : '';
    const milestone = strategy === 'auto' ? 'auto milestone' : 'e2e milestone';
    if (!handoffText.includes(milestone)) problems.push('handoff file missing milestone');
    if (strategy === 'auto') {
      for (const expected of ['node-nudge', 'self-check']) {
        if (!results.includes(expected)) problems.push(`auto: log.jsonl missing result "${expected}": ${JSON.stringify(results)}`);
      }
      if (log.some((l) => l.manual === true)) problems.push('auto: compaction came from a manual trigger');
      const nudge = log.find((l) => l.result === 'node-nudge');
      if (nudge?.kind !== 'spec-plan') problems.push(`auto: unexpected node-nudge: ${JSON.stringify(nudge)}`);
    }

    const sessionFiles = fs.readdirSync(sessionDir).filter((f) => f.endsWith('.jsonl'));
    const sessionEntries = sessionFiles.flatMap((f) => readJsonl(path.join(sessionDir, f)));
    if (!sessionEntries.some((e) => e.type === 'compaction')) problems.push('session file has no compaction entry');

    const offer = (name) => mock.requests.some((r) => Array.isArray(r.body.tools) && r.body.tools.some((t) => (t.function?.name ?? t.name) === name));
    if (!offer('compact_now')) problems.push('compact_now tool was not offered to the model');
    if (!offer('self_compact_recall')) problems.push('self_compact_recall tool was not offered to the model');
    if (strategy !== 'auto') {
      const recallText = JSON.stringify(recallEnd.result ?? '');
      if (!recallText.includes('match') || !recallText.includes('entry')) problems.push(`recall result unexpected: ${recallText.slice(0, 200)}`);
    }

    if (state.events.some((e) => e.type === 'extension_error')) problems.push(`extension_error event: ${JSON.stringify(state.events.filter((e) => e.type === 'extension_error')).slice(0, 300)}`);

    console.log(`[e2e:${strategy}] log: ${results.join(' -> ')}`);
    console.log(`[e2e:${strategy}] compaction: ${JSON.stringify({ tokensBefore: compactEnd.result.tokensBefore, estimatedTokensAfter: compactEnd.result.estimatedTokensAfter })}`);
    if (state.stderr.trim()) console.log(`[e2e:${strategy}] stderr tail:\n`, tail(state.stderr));
    return { problems, root };
  } catch (error) {
    const problems = [`${error.message}`];
    console.error(`\n[e2e:${strategy}] ERROR: ${error.message}`);
    console.error('[e2e] stderr tail:\n', tail(state.stderr));
    console.error('[e2e] last events:\n', state.events.slice(-12).map((e) => JSON.stringify(e).slice(0, 240)).join('\n'));
    return { problems, root };
  } finally {
    try { child.stdin.end(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
    await mock.close();
    if (process.env.E2E_KEEP) console.log(`[e2e:${strategy}] kept ${root}`);
    else { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

async function main() {
  let failed = false;
  const strategies = process.env.E2E_ONLY ? process.env.E2E_ONLY.split(',') : ['summary', 'handoff', 'auto'];
  for (const strategy of strategies) {
    const { problems } = await runScenario(strategy);
    if (problems.length > 0) {
      failed = true;
      console.error(`\n[e2e:${strategy}] FAILED:\n- ${problems.join('\n- ')}`);
    } else {
      console.log(`[e2e:${strategy}] PASS`);
    }
  }
  console.log(failed ? '\n[e2e] FAIL' : '\n[e2e] PASS (summary + handoff + auto)');
  process.exitCode = failed ? 1 : 0;
}

main();
