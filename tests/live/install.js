/**
 * Installs the pushed repository into a throwaway profile of each host, runs one turn against the
 * mock model, and expects one "loaded" line in the log.
 *
 *   node tests/live/install.js [claude|dsh|pi ...]    LIVE_KEEP=1 keeps the temp directories
 *
 * Needs the host CLIs on PATH and git access to the repository.
 */
import fs from 'node:fs'
import path from 'node:path'
import { claudeEnv, dshPatch, piModels, runNamed, withSandbox, writeJson } from './sandbox.js'

const REPO = 'PettingFishV/compact-wise'

/** @type {Record<string, (box: import('./sandbox.js').Sandbox) => Promise<string>>} each returns its log file */
const HOSTS = {
  async claude({ home, mock, run }) {
    const env = { CLAUDE_CONFIG_DIR: path.join(home, '.claude') }
    await run(`claude plugin marketplace add ${REPO}`, env)
    await run('claude plugin install compact-wise@compact-wise', env)
    await run('claude -p hello --model claude-sonnet-5-6', { ...env, ...claudeEnv(mock.url) })
    return path.join(home, '.claude/compact-wise/log.jsonl')
  },

  async dsh({ home, mock, run }) {
    const env = { DSH_HOME: path.join(home, '.dsh') }
    await run(`dsh plugin --profile headless add github:${REPO}`, env)
    writeJson(path.join(env.DSH_HOME, 'profiles/headless/cordis.patch.yml'), dshPatch(mock.url))
    await run('dsh headless hello', { ...env, MOCK_API_KEY: 'test-key' })
    return path.join(env.DSH_HOME, 'compact-wise/log.jsonl')
  },

  async pi({ home, mock, run }) {
    const env = { PI_CODING_AGENT_DIR: path.join(home, '.pi/agent') }
    await run(`pi install git:github.com/${REPO}`, env)
    writeJson(path.join(env.PI_CODING_AGENT_DIR, 'models.json'), piModels(mock.url))
    await run('pi -p --provider mock --model mock-model --no-mcp hello', env)
    return path.join(env.PI_CODING_AGENT_DIR, 'compact-wise/log.jsonl')
  },
}

await runNamed(Object.fromEntries(Object.entries(HOSTS).map(([name, install]) => [name, () => withSandbox(name, undefined, async (box) => {
  const log = await install(box)
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []
  console.log(`log: ${lines.join(' ') || '(none)'}; model requests: ${box.mock.requests.length}`)
  const row = lines.length === 1 ? JSON.parse(lines[0]) : {}
  return row.host === name && row.result === 'loaded' && box.mock.requests.length > 0
})])))
