// A throwaway home directory for one host CLI, with the mock model as its only provider.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startMock } from './mock.js'

/**
 * @typedef {object} Sandbox
 * @property {string} root
 * @property {string} home
 * @property {Awaited<ReturnType<typeof startMock>>} mock
 * @property {string} work the working directory of every command
 * @property {Record<string, string | undefined>} base the environment without anything that points at a real profile
 * @property {(command: string, env?: Record<string, string>) => Promise<string>} run rejects on a non-zero exit
 * @property {(command: string, env?: Record<string, string>) => Child} start
 */

/**
 * A host that talks JSON lines on stdin and stdout.
 * @typedef {object} Child
 * @property {(message: object) => void} send
 * @property {(handler: (message: any) => void) => void} onMessage
 * @property {() => Promise<void>} stop closes stdin and waits for the exit
 * @property {() => string} output everything that is not a JSON line
 */

/** @param {string} file @param {unknown} value */
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
}

/** @param {string} url */
export const claudeEnv = (url) => ({ ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'test-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' })

/** cordis.patch.yml of a dsh profile (JSON is YAML). @param {string} url */
export const dshPatch = (url) => [
  { id: 'llm-pi-ai', config: { providers: { mock: {
    displayName: 'Mock', apiKeyEnv: 'MOCK_API_KEY', api: 'openai-completions', baseURL: `${url}/v1`,
    models: [{ id: 'mock-model', name: 'Mock Model', contextWindow: 1_000_000, maxTokens: 32_000, input: ['text'] }],
  } } } },
  { id: 'agent-default-model', config: { provider: 'mock', model: 'mock-model' } },
]

/** models.json of a Pi agent directory. @param {string} url */
export const piModels = (url) => ({ providers: { mock: {
  baseUrl: `${url}/v1`, api: 'openai-completions', apiKey: 'mock',
  models: [{ id: 'mock-model', name: 'Mock Model', contextWindow: 1_000_000, maxTokens: 8_192, reasoning: false, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
} } })

/**
 * @template T
 * @param {string} name
 * @param {Parameters<typeof startMock>[0]} script
 * @param {(box: Sandbox) => Promise<T>} use
 * @returns {Promise<T>}
 */
export async function withSandbox(name, script, use) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `compact-wise-live-${name}-`)))
  const [home, work] = ['home', 'work'].map((d) => path.join(root, d))
  fs.mkdirSync(home)
  fs.mkdirSync(work)
  const mock = await startMock(script)
  const base = {
    // Nothing that points at a real profile.
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CLAUDE|ANTHROPIC|ORCA|DSH|PI_)/i.test(key))),
    HOME: home,
    USERPROFILE: home,
    // Git credentials for a private repository.
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL ?? path.join(os.homedir(), '.gitconfig'),
  }
  /** @type {Sandbox['run']} */
  const run = (command, env = {}) => new Promise((resolve, reject) => {
    const child = spawn(command, { cwd: work, env: { ...base, ...env }, shell: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let output = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d })
    const timer = setTimeout(() => child.kill(), 240_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      console.log(`[${name}] $ ${command} -> exit ${code}\n${output.trim().replace(/^/gm, '    ')}`.split(root).join('<tmp>'))
      if (code === 0) resolve(output)
      else reject(new Error(`"${command}" exited ${code}`))
    })
  })
  /** @type {Set<Child>} */
  const children = new Set()
  /** @type {Sandbox['start']} */
  const start = (command, env = {}) => {
    const child = spawn(command, { cwd: work, env: { ...base, ...env }, shell: true, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const closed = new Promise((resolve) => { child.on('close', resolve) })
    /** @type {((message: any) => void)[]} */
    const handlers = []
    let [other, partial] = ['', '']
    child.stderr.on('data', (d) => { other += d })
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (partial + d).split('\n')
      partial = lines.pop() ?? ''
      for (const line of lines) {
        let message
        try {
          message = JSON.parse(line)
        } catch {
          other += `${line}\n`
          continue
        }
        for (const handler of handlers) handler(message)
      }
    })
    child.stdin.on('error', () => {})
    /** @type {Child} */
    const made = {
      send: (message) => { child.stdin.write(`${JSON.stringify(message)}\n`) },
      onMessage: (handler) => { handlers.push(handler) },
      output: () => other.split(root).join('<tmp>'),
      async stop() {
        children.delete(made)
        child.stdin.end()
        // The shell's own child outlives a plain kill on Windows.
        const timer = setTimeout(() => (process.platform === 'win32' ? spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']) : child.kill()), 10_000)
        await closed
        clearTimeout(timer)
      },
    }
    children.add(made)
    return made
  }
  try {
    return await use({ root, home, work, base, mock, run, start })
  } finally {
    for (const child of children) await child.stop()
    mock.close()
    if (process.env.LIVE_KEEP) console.log(`kept ${root}`)
    else fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
  }
}

/**
 * Runs the named checks one after another; any failure makes the process exit 1.
 * @param {Record<string, () => Promise<boolean>>} checks
 */
export async function runNamed(checks) {
  const names = process.argv.slice(2)
  for (const name of names.length > 0 ? names : Object.keys(checks)) {
    const ok = await checks[name]().catch((error) => {
      console.log(`${name}: ${error.message}`)
      return false
    })
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
    if (!ok) process.exitCode = 1
  }
}
