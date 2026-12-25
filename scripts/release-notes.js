// Prints the changelog section of a release: node scripts/release-notes.js v1.2.3
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/**
 * @param {string} changelog
 * @returns {{ version: string, notes: string }[]} newest first
 */
export function sections(changelog) {
  return changelog.split(/^## /m).slice(1).map((part) => {
    const [heading, ...body] = part.split('\n')
    return { version: heading.trim().split(/\s/)[0], notes: body.join('\n').trim() }
  })
}

/**
 * @param {string} tag
 * @param {string} version from package.json
 * @param {string} changelog
 */
export function releaseNotes(tag, version, changelog) {
  if (tag !== `v${version}`) throw new Error(`tag ${tag} does not match version ${version}`)
  const notes = sections(changelog).find((s) => s.version === version)?.notes
  if (!notes) throw new Error(`CHANGELOG.md has no notes for ${version}`)
  // A release page does not resolve relative links.
  return notes.replaceAll('](./', `](https://github.com/PettingFishV/compact-wise/blob/${tag}/`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  console.log(releaseNotes(process.argv[2] ?? '', version, readFileSync('CHANGELOG.md', 'utf8')))
}
