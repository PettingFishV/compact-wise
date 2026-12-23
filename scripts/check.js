// Repository rules that no type checker or test covers. Exits 1 and lists every violation.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { sections } from './release-notes.js'

/**
 * @param {Record<string, string | undefined>} versions file -> version
 * @returns {string[]} violations
 */
export function versionMismatch(versions) {
  const all = Object.values(versions)
  return all.every(Boolean) && new Set(all).size === 1 ? [] : [`versions differ: ${JSON.stringify(versions)}`]
}

/**
 * Changes that wait for a release stand above it, under "Unreleased".
 * @param {string} changelog
 * @returns {string | undefined} the newest version
 */
export function changelogVersion(changelog) {
  return sections(changelog).find((s) => s.version !== 'Unreleased')?.version
}

/**
 * `npm ci` accepts a lock that lacks an optional peer; Claude Code warns every user about it on install.
 * @param {Record<string, any>} manifest package.json
 * @param {{ packages: Record<string, any> }} lock
 * @returns {string[]} violations
 */
export function lockMismatch(manifest, lock) {
  /** @param {Record<string, any>} from @param {string} key */
  const listed = (from, key) => JSON.stringify(Object.entries(from[key] ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)))
  return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .filter((key) => listed(manifest, key) !== listed(lock.packages[''], key))
    .map((key) => `package-lock.json: ${key} differ from package.json`)
}

const HOST_GLOBAL = new RegExp([
  /(?<![.\w$'"])(process|Buffer|require|globalThis|console|performance|fetch|queueMicrotask|(?:set|clear)(?:Timeout|Interval|Immediate))\b(?!\s*:)/,
  // Time comes from Host too.
  /\b(AbortSignal\.timeout|Date\.now|new Date(?=\(\)))/,
].map((r) => r.source).join('|'))

/**
 * Core also runs in Claude Code's mod runtime, which has no node: modules.
 * @param {string} file
 * @param {string} source
 * @returns {string[]} violations
 */
export function impureCore(file, source) {
  const out = []
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1')
  for (const [i, line] of code.split('\n').entries()) {
    const target = /(?:\bfrom|\bimport)\s*\(?\s*['"]([^'"]+)['"]/.exec(line)?.[1]
    if (target !== undefined && (!target.startsWith('./') || target.includes('..'))) out.push(`${file}:${i + 1}: core imports ${target}`)
    const [, name, clock] = HOST_GLOBAL.exec(line) ?? []
    const global = name ?? clock
    if (global !== undefined) out.push(`${file}:${i + 1}: core uses ${global}`)
  }
  return out
}

/**
 * Text for people and models lives in core/strings.js; everything else in code stays ASCII.
 * @param {string} file
 * @param {string} source
 * @returns {string[]} violations
 */
export function nonAscii(file, source) {
  return source.split('\n').flatMap((line, i) => (/[^\x00-\x7F]/.test(line) ? [`${file}:${i + 1}: non-ASCII`] : []))
}

function main() {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    .split('\n').filter((f) => f && existsSync(f))
  /** @param {string} f */
  const read = (f) => readFileSync(f, 'utf8')
  const problems = [
    ...versionMismatch({
      'package.json': JSON.parse(read('package.json')).version,
      'package-lock.json': JSON.parse(read('package-lock.json')).version,
      'plugin.json': JSON.parse(read('.claude-plugin/plugin.json')).version,
      'CHANGELOG.md': changelogVersion(read('CHANGELOG.md')),
    }),
    ...lockMismatch(JSON.parse(read('package.json')), JSON.parse(read('package-lock.json'))),
    ...files.filter((f) => /^core\/.*\.js$/.test(f)).flatMap((f) => impureCore(f, read(f))),
    ...files.filter((f) => /\.(js|ts|json|ya?ml)$/.test(f) && f !== 'core/strings.js').flatMap((f) => nonAscii(f, read(f))),
  ]
  for (const p of problems) console.error(p)
  console.log(`check: ${files.length} files, ${problems.length} problems`)
  process.exitCode = problems.length > 0 ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()
