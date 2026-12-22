/**
 * End-to-end run for pi-self-compact against a real Pi process in RPC mode,
 * with a scripted local mock provider and a temporary home, agent, session and
 * data directory.
 *
 *   summary  steer line -> compact_now -> Pi's summarizer -> work resumes; recall finds old text
 *   handoff  the same with the handoff as the summary, no summarizer request
 *   quiet    private question answered COMPACT -> compaction, no prompt submitted
 *   wait     private question answered WAIT -> no compaction, asked again only after 10K growth
 *
 * PI_CLI=<path to pi's dist/cli.js>, E2E_ONLY=quiet,wait, E2E_VERBOSE=1, E2E_KEEP=1
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { JUDGE_MARK, NOTE_MARK, newText, startMockServer } from './mock-openai.mjs';

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Quiet time in these runs, minutes (0.6 s). */
const QUIET_MIN = 0.01;
const SETTLED_MS = 2_500;
const QUIET_NOTE = 'The context was compacted while the session was quiet';

function piCli() {
  const candidates = [
    process.env.PI_CLI,
    process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js') : undefined,
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return { cmd: process.execPath, prefix: [c] };
  return { cmd: process.platform === 'win32' ? 'pi.cmd' : 'pi', prefix: [] };
}

const delay = (ms) => new Promise((r) => { setTimeout(r, ms); });
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const isSummarizer = (r) => /checkpoint summary|concise checkpoint/i.test(JSON.stringify(r.body.messages));
const isJudge = (r) => newText(r.body.messages).includes(JUDGE_MARK);

async function startPi(name, { selfCompact, verdict }) {
  const mock = await startMockServer(verdict);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `pi-self-compact-e2e-${name}-`));
  const dir = (sub) => {
    const full = path.join(root, sub);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  const [home, agentDir, workDir, sessionDir, dataDir] = ['home', 'agent', 'work', 'sessions', 'data'].map(dir);
  fs.writeFileSync(path.join(agentDir, 'models.json'), JSON.stringify({
    providers: {
      mock: {
        baseUrl: `http://127.0.0.1:${mock.port}/v1`,
        api: 'openai-completions',
        apiKey: 'mock',
        models: [{
          id: 'mock-model', name: 'Mock Model', contextWindow: 1_000_000, maxTokens: 8_192, reasoning: false,
          cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
        }],
      },
    },
  }), 'utf8');
  fs.writeFileSync(path.join(agentDir, 'settings.json'), JSON.stringify({
    packages: [PACKAGE_DIR],
    selfCompact: { language: 'en', dataDir, quietAfterMin: QUIET_MIN, ...selfCompact },
  }), 'utf8');

  const cli = piCli();
  const child = spawn(cli.cmd, [
    ...cli.prefix, '--mode', 'rpc', '--agent-dir', agentDir, '--session-dir', sessionDir, '--provider', 'mock', '--model', 'mock-model', '--no-mcp',
  ], {
    cwd: workDir,
    env: { ...process.env, HOME: home, USERPROFILE: home, PI_CODING_AGENT_DIR: agentDir, PI_SUBAGENT_CHILD: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: process.platform === 'win32' && cli.cmd.endsWith('.cmd'),
  });
  const events = [];
  let stderr = '';
  let exit;
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    const lines = (buf + chunk).split('\n');
    buf = lines.pop();
    for (const line of lines.filter((l) => l.trim())) {
      if (process.env.E2E_VERBOSE) console.log('[event]', line.slice(0, 300));
      events.push(JSON.parse(line));
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('exit', (code, signal) => { exit = `code=${code} signal=${signal}`; });
  child.on('error', (error) => { exit = error.message; });

  const waitFor = async (predicate, label, from = 0) => {
    const deadline = Date.now() + 60_000;
    for (;;) {
      const at = events.findIndex((e, i) => i >= from && predicate(e));
      if (at >= 0) return events[at];
      if (exit || Date.now() > deadline) {
        throw new Error(`${exit ? `pi exited (${exit})` : 'timeout'} waiting for ${label}\nlog: ${JSON.stringify(log().map((l) => l.result))}\n${stderr.slice(-3_000)}`);
      }
      await delay(25);
    }
  };
  let commands = 0;
  const send = async (command) => {
    commands += 1;
    const id = `c${commands}`;
    child.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
    const response = await waitFor((e) => e.type === 'response' && e.id === id, `response to ${command.type}`);
    assert.notEqual(response.success, false, JSON.stringify(response));
    return response;
  };
  const log = () => readJsonl(path.join(dataDir, 'log.jsonl'));
  await send({ type: 'get_state' });
  return {
    root, mock, events, dataDir, log, send, waitFor,
    /** Send a prompt and wait until the agent settles. */
    async prompt(message) {
      const from = events.length;
      await send({ type: 'prompt', message });
      await waitFor((e) => e.type === 'agent_settled', `agent_settled after "${message}"`, from);
    },
    count: (type) => events.filter((e) => e.type === type).length,
    sessionText: () => fs.readdirSync(sessionDir, { recursive: true }).filter((f) => f.endsWith('.jsonl')).map((f) => fs.readFileSync(path.join(sessionDir, f), 'utf8')).join('\n'),
    async stop() {
      child.stdin.end();
      child.kill();
      await mock.close();
      if (process.env.E2E_KEEP) console.log(`kept ${root}`);
      else fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/** The question rides on the exact request of the last turn. */
function assertCachedPrefix(requests) {
  const at = requests.findIndex(isJudge);
  const { messages: asked, ...judge } = requests[at].body;
  const { messages: main, ...turn } = requests.slice(0, at).findLast((r) => !isSummarizer(r) && !isJudge(r)).body;
  assert.deepEqual(asked.slice(0, main.length), main, 'message prefix differs from the last request');
  assert.deepEqual(asked.slice(main.length).map((m) => m.role), ['assistant', 'user']);
  assert.deepEqual(judge, turn, 'model, tools or parameters differ from the last request');
}

async function longTask(pi, strategy) {
  await pi.prompt('E2E-FILLER: reply with the filler text only.');
  await pi.prompt('E2E-WORK: do the long task.');
  const { result } = await pi.waitFor((e) => e.type === 'compaction_end' && e.result?.summary, 'compaction');
  await pi.waitFor((e) => e.type === 'message_end' && JSON.stringify(e.message).includes('CONTINUATION-OK'), 'continuation');
  await delay(300);
  const results = pi.log().map((l) => l.result);
  for (const expected of ['steer', 'queued', 'host-compact', 'done', 'continued', 'p-sample']) assert.ok(results.includes(expected), `log misses ${expected}: ${results}`);
  const written = pi.sessionText().split('\n').filter((l) => l.includes('"toolName":"write"')).join('\n');
  assert.match(written, /Call compact_now at the next safe step/, 'steer line is not in the tool result');
  const summarizer = pi.mock.requests.filter(isSummarizer);
  if (strategy === 'handoff') {
    assert.match(result.summary, /Handoff: e2e milestone/);
    assert.equal(summarizer.length, 0, 'a summarizer request was sent');
  } else {
    assert.match(result.summary, /MOCK-SUMMARY/);
    assert.match(JSON.stringify(summarizer[0].body.messages), /requested by the model in the middle of a task.*Handoff: e2e milestone/);
  }
  assert.equal(fs.readdirSync(path.join(pi.dataDir, 'handoff')).length, 1);
  await pi.prompt('E2E-RECALL: find where the old text appeared.');
  const recall = await pi.waitFor((e) => e.type === 'tool_execution_end' && e.toolName === 'self_compact_recall', 'recall');
  assert.match(JSON.stringify(recall.result), /match.*entry/);
}

const SCENARIOS = {
  summary: { run: (pi) => longTask(pi, 'summary') },
  handoff: { selfCompact: { strategy: 'handoff' }, run: (pi) => longTask(pi, 'handoff') },
  quiet: {
    verdict: `COMPACT: the work is closed\n${NOTE_MARK} keep port 8123`,
    async run(pi) {
      await pi.prompt('E2E-FILLER: reply with the filler text only.');
      await pi.prompt('E2E-SIZE 200000');
      await pi.waitFor((e) => e.type === 'compaction_end' && e.result?.summary, 'quiet compaction');
      await delay(SETTLED_MS);
      assert.equal(pi.count('compaction_end'), 1);
      assert.equal(pi.count('agent_start'), 2, 'a run started after the quiet compaction');
      const { requests } = pi.mock;
      assert.equal(requests.filter(isJudge).length, 1);
      assertCachedPrefix(requests);
      const summarizer = requests.filter(isSummarizer);
      assert.ok(summarizer.some((r) => JSON.stringify(r.body.messages).includes(NOTE_MARK)), 'the notes did not reach the summarizer');
      assert.equal(requests.length, 3 + summarizer.length, 'unexpected request after the compaction');
      const [verdict] = pi.log().filter((l) => l.result === 'judge:compact');
      assert.equal(verdict.cacheRead, 200_000);

      await pi.prompt('E2E-SIZE 30000');
      const next = requests.at(-1).body.messages;
      assert.equal(JSON.stringify(next).split(QUIET_NOTE).length - 1, 1, 'the next prompt carries the line once');
      assert.ok(newText(next).includes(QUIET_NOTE));
      await pi.prompt('E2E-SIZE 31000');
      assert.equal(newText(requests.at(-1).body.messages).includes(QUIET_NOTE), false);
      for (const mark of [JUDGE_MARK, NOTE_MARK]) {
        assert.equal(pi.sessionText().includes(mark), false, `${mark} is in the session file`);
        assert.equal(JSON.stringify(pi.events).includes(mark), false, `${mark} was shown`);
        assert.equal(JSON.stringify(requests.at(-1).body).includes(mark), false, `${mark} is in a later request`);
      }
      assert.match(pi.sessionText(), /self-compact-judge/, 'the cost is not recorded');
    },
  },
  wait: {
    verdict: `WAIT: debugging ${NOTE_MARK}`,
    async run(pi) {
      const asked = () => pi.mock.requests.filter(isJudge).length;
      await pi.prompt('E2E-FILLER: reply with the filler text only.');
      await pi.prompt('E2E-SIZE 200000');
      await delay(SETTLED_MS);
      assert.equal(asked(), 1);
      assertCachedPrefix(pi.mock.requests);
      await pi.prompt('E2E-SIZE 205000');
      await delay(SETTLED_MS);
      assert.equal(asked(), 1, 'asked again before 10K growth');
      await pi.prompt('E2E-SIZE 215000');
      await delay(SETTLED_MS);
      assert.equal(asked(), 2);
      assert.equal(pi.count('compaction_start'), 0, 'WAIT compacted');
      assert.equal(pi.count('agent_start'), 4);
      for (const mark of [JUDGE_MARK, NOTE_MARK]) assert.equal(pi.sessionText().includes(mark), false, `${mark} is in the session file`);
    },
  },
};

let failed = false;
const names = process.env.E2E_ONLY ? process.env.E2E_ONLY.split(',') : Object.keys(SCENARIOS);
for (const name of names) {
  const { run, ...options } = SCENARIOS[name];
  const pi = await startPi(name, options);
  try {
    await run(pi);
    assert.equal(pi.count('extension_error'), 0, JSON.stringify(pi.events.find((e) => e.type === 'extension_error')));
    assert.deepEqual(pi.log().filter((l) => l.result === 'error'), []);
    console.log(`[e2e:${name}] PASS  ${pi.log().map((l) => l.result).join(' -> ')}`);
  } catch (error) {
    failed = true;
    console.error(`[e2e:${name}] FAIL ${error.message.slice(0, 3_000)}`);
  } finally {
    await pi.stop();
  }
}
console.log(failed ? '[e2e] FAIL' : `[e2e] PASS (${names.join(' + ')})`);
process.exitCode = failed ? 1 : 0;
