/**
 * Measures the host behaviour docs/en/DESIGN.md relies on, against the mock model.
 *
 *   node tests/live/probe.js [claude|dsh|pi ...]    LIVE_KEEP=1 keeps the temp directories
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeEnv, dshPatch, piModels, runNamed, withSandbox, writeJson } from './sandbox.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** @param {string} file */
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))

/** @param {unknown} value */
const show = (value) => console.log(JSON.stringify(value))

/**
 * Polls `<name>.txt` between `<name>.start` and `<name>.stop`.
 * @param {string} dir @param {string} name
 */
async function watch(dir, name) {
  const seen = { whole: 0, torn: 0, missing: 0, locked: 0 }
  /** @param {string} mark */
  const has = (mark) => fs.existsSync(path.join(dir, `${name}.${mark}`))
  while (!has('start')) await new Promise((r) => { setTimeout(r, 20) })
  while (!has('stop')) {
    try {
      const text = fs.readFileSync(path.join(dir, `${name}.txt`), 'utf8')
      seen[/^(a{400000}|b{400000})$/.test(text) ? 'whole' : 'torn'] += 1
    } catch (error) {
      seen[/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT' ? 'missing' : 'locked'] += 1
    }
    await new Promise((r) => { setImmediate(r) })
  }
  return seen
}

await runNamed({
  // $.model.fork: result, usage, abort. $.fs.rename against a plain $.fs.write.
  claude: () => withSandbox('claude', ({ body }) => (JSON.stringify(body.messages.at(-1)).includes('PROBE-SLOW') ? { stallMs: 20_000 } : {}), async ({ root, home, mock, run }) => {
    const dir = path.join(root, 'probe')
    fs.mkdirSync(dir)
    const reads = Promise.all(['write', 'rename', 'retried'].map((name) => watch(dir, name)))
    await run(`claude -p hello --model claude-sonnet-5-6 --plugin-dir "${path.join(HERE, 'probe-claude')}"`, {
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'), PROBE_DIR: dir.replaceAll('\\', '/'), ...claudeEnv(mock.url),
    })
    const out = JSON.parse(fs.readFileSync(path.join(dir, 'out.json'), 'utf8'))
    const [write, rename, retried] = await reads
    show({ fork: out.fork })
    show({ forkAborted: out.forkAborted })
    show({ forkAlreadyAborted: out.forkAlreadyAborted })
    show({ write: { ...out.write, reads: write } })
    show({ rename: { ...out.rename, reads: rename } })
    show({ retried: { ...out.retried, reads: retried, mostTries: out.mostTries } })
    show({ alone: out.alone })
    show({ requests: mock.requests.map((r) => ({ last: JSON.stringify(r.body.messages.at(-1)).match(/PROBE-\w+|hello/)?.[0], tools: r.body.tools?.length, closedEarly: r.closedEarly })) })
    return true
  }),

  // What a plugin sees when the user stops a turn, and whether host packages resolve from a plugin.
  dsh: () => withSandbox('dsh', () => ({ stallMs: 20_000 }), async ({ root, home, mock, run }) => {
    const env = { DSH_HOME: path.join(home, '.dsh'), MOCK_API_KEY: 'test-key', PROBE_OUT: path.join(root, 'out.jsonl'), PROBE_CANCEL: '1' }
    await run(`dsh plugin --profile headless add "file:${path.join(HERE, 'probe-dsh').replaceAll('\\', '/')}"`, env)
    writeJson(path.join(env.DSH_HOME, 'profiles/headless/cordis.patch.yml'), dshPatch(mock.url))
    // A stopped headless turn may exit non-zero.
    await run('dsh headless hello', env).catch((error) => console.log(error.message))
    readJsonl(env.PROBE_OUT).forEach(show)
    show({ requests: mock.requests.map((r) => ({ closedEarly: r.closedEarly })) })
    return true
  }),

  // Tool parameters as a plain JSON Schema object.
  pi: () => withSandbox('pi', (_request, index) => [
    { tool: { name: 'probe', args: { n: '3', mode: 'a', note: null } } },
    { tool: { name: 'probe', args: { n: 0, mode: 'z' } } },
  ][index] ?? {}, async ({ root, home, mock, run }) => {
    const env = { PI_CODING_AGENT_DIR: path.join(home, '.pi/agent'), PROBE_OUT: path.join(root, 'out.jsonl') }
    writeJson(path.join(env.PI_CODING_AGENT_DIR, 'models.json'), piModels(mock.url))
    await run(`pi -p --provider mock --model mock-model --no-mcp -e "${path.join(HERE, 'probe-pi.js')}" hello`, env)
    show({ sent: mock.requests[0].body.tools.find((/** @type {any} */ t) => t.function.name === 'probe') })
    show({ executed: readJsonl(env.PROBE_OUT) })
    show({ toolResults: mock.requests.at(-1)?.body.messages.filter((/** @type {any} */ m) => m.role === 'tool').map((/** @type {any} */ m) => m.content) })
    return true
  }),
})
