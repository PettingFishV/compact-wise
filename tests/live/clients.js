// Drives the installed hosts through the protocols their front ends use, with this checkout as the plugin.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshPatch, piModels, writeJson } from './sandbox.js'

/**
 * @typedef {object} Client
 * @property {(text: string) => Promise<void>} prompt a person's message; resolves when the host has settled
 * @property {() => Promise<void>} stop
 * @property {() => string} output
 * @property {string} dataDir
 * @property {string} record events as the host sent them
 *
 * @typedef {{ quietAfterMin?: number, web?: boolean }} Options
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '../..')

/** @param {string} p */
const slash = (p) => p.replaceAll('\\', '/')

/** A small trusted P, so that a turn of some 100k tokens crosses the lines. @param {string} dataDir @param {string} work */
const seedProfile = (dataDir, work) =>
  writeJson(path.join(dataDir, 'profile.json'), { byProject: Object.fromEntries([work, slash(work)].map((cwd) => [cwd, { p: 1000, n: 3 }])) })

/** @param {string} what @param {Promise<any>} promise @returns {Promise<any>} */
function within(what, promise, ms = 60_000) {
  /** @type {NodeJS.Timeout} */
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer to ${what} in ${ms} ms`)), ms) }),
  ]).finally(() => clearTimeout(timer))
}

/**
 * The ACP app, which is what Orca runs, or the web app, where each session has a preset with an engine of its own.
 * @param {import('./sandbox.js').Sandbox} box @param {Options} options @returns {Promise<Client>}
 */
export async function startDsh({ root, home, work, mock, start }, { quietAfterMin, web }) {
  const app = web ? 'web' : 'acp'
  const DSH_HOME = path.join(home, '.dsh')
  const profile = path.join(DSH_HOME, 'profiles', app)
  const dataDir = path.join(DSH_HOME, 'compact-wise')
  const record = path.join(root, 'events.jsonl')
  seedProfile(dataDir, work)
  /** @type {Record<string, string>} */
  const links = { 'compact-wise': REPO, 'compact-wise-record': path.join(HERE, 'record-dsh'), ...(web ? { 'compact-wise-web': path.join(HERE, 'web-dsh') } : {}) }
  writeJson(path.join(profile, 'package.json'), {
    name: `dsh-profile-${app}`,
    private: true,
    dependencies: Object.fromEntries(Object.entries(links).map(([id, dir]) => [id, `link:${slash(dir)}`])),
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', `@deepseek-ai/dsh-${app}-app`, ...Object.keys(links)] } },
  })
  fs.writeFileSync(path.join(profile, 'cordis.yml'), '[]\n')
  fs.writeFileSync(path.join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n')
  fs.mkdirSync(path.join(profile, 'node_modules'))
  for (const [id, dir] of Object.entries(links)) fs.symlinkSync(dir, path.join(profile, 'node_modules', id), 'junction')
  writeJson(path.join(profile, 'cordis.patch.yml'), [
    ...['hmr', 'session-title-llm', 'session-title'].map((id) => ({ id, disabled: true })),
    ...dshPatch(mock.url),
    // This app does not read the default model.
    ...(web ? [] : [{ id: 'acp', config: { provider: 'mock', model: 'mock-model' } }]),
    { id: 'compact-wise', config: { quietAfterMin } },
  ])

  const child = start(`dsh --profile ${app}${web ? ' --no-open --port 0' : ''}`, { DSH_HOME, MOCK_API_KEY: 'test-key', DSH_PERMISSION_MODE: 'danger-full-access', RECORD_OUT: record })
  /** @type {Map<number, { resolve(value: any): void, reject(error: Error): void }>} */
  const waiting = new Map()
  child.onMessage((message) => {
    if (message.method === 'session/request_permission') {
      child.send({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } })
      return
    }
    const call = message.method === undefined ? waiting.get(message.id) : undefined
    if (!call) return
    waiting.delete(message.id)
    if (message.error) call.reject(new Error(JSON.stringify(message.error)))
    else call.resolve(message.result)
  })
  let lastId = 0
  /** @param {number} id @returns {Promise<any>} */
  const answer = (id) => new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }) })
  const ready = web && answer(0)
  /** @param {string} method @param {object} params */
  const request = (method, params) => within(method, (() => {
    lastId += 1
    const promise = answer(lastId)
    child.send({ jsonrpc: '2.0', id: lastId, method, params })
    return promise
  })())
  const stop = async () => {
    await child.stop()
    // First: a recursive delete must never follow a link into this checkout.
    for (const id of Object.keys(links)) fs.unlinkSync(path.join(profile, 'node_modules', id))
  }
  try {
    /** @type {Client['prompt']} */
    let prompt
    if (web) {
      await within('start', Promise.resolve(ready))
      await request('create', { cwd: work })
      prompt = (text) => request('prompt', { text })
    } else {
      await request('initialize', { protocolVersion: 1, clientCapabilities: {} })
      const { sessionId } = await request('session/new', { cwd: work, mcpServers: [] })
      prompt = (text) => request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
    }
    return {
      prompt,
      stop,
      output: child.output,
      dataDir,
      record,
    }
  } catch (error) {
    await stop()
    throw new Error(`${/** @type {Error} */ (error).message}\n${child.output()}`)
  }
}

/** RPC mode. @param {import('./sandbox.js').Sandbox} box @param {Options} options @returns {Promise<Client>} */
export async function startPi({ root, home, work, mock, start }, { quietAfterMin }) {
  const agentDir = path.join(home, '.pi/agent')
  const dataDir = path.join(agentDir, 'compact-wise')
  const record = path.join(root, 'events.jsonl')
  seedProfile(dataDir, work)
  writeJson(path.join(agentDir, 'models.json'), piModels(mock.url))
  // Small enough that a short session has something to summarize.
  writeJson(path.join(agentDir, 'settings.json'), { packages: [REPO], compaction: { keepRecentTokens: 100 }, 'compact-wise': { quietAfterMin } })
  const child = start(`pi --mode rpc --provider mock --model mock-model --no-mcp -e "${path.join(HERE, 'record-pi.js')}"`, { PI_CODING_AGENT_DIR: agentDir, RECORD_OUT: record })
  let failures = ''
  /** @type {(() => void)[]} */
  const settled = []
  child.onMessage((message) => {
    if (message.type === 'agent_settled') settled.splice(0).forEach((done) => done())
    if (message.type === 'extension_error' || message.success === false) failures += `${JSON.stringify(message)}\n`
  })
  let lastId = 0
  return {
    prompt: (message) => within('prompt', new Promise((resolve) => {
      settled.push(() => resolve(undefined))
      lastId += 1
      child.send({ id: String(lastId), type: 'prompt', message })
    })),
    stop: child.stop,
    output: () => failures + child.output(),
    dataDir,
    record,
  }
}
