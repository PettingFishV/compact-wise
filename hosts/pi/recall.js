// Pi keeps the whole history but has no search over it, and one line of the session file can hold a whole tool result,
// so a grep there returns far too much.

/** @typedef {import('./types.d.ts').Entry} Entry */

export const RECALL = 'compact_wise_recall'
const SHOWN = 160
const AROUND = 360
const ENTRY_CAP = 6_000
const MAX_HITS = 20
const EMPTY = 'No match in the session history. Try another word, or a /regular expression/.'

/** @param {unknown} content */
export const textOf = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : ''

/** Our own messages, also from when the plugin was called evercontext. */
const OURS = /^(?:compact-wise|evercontext)-/

/** What the model could have seen, compacted or not, oldest first. @param {Entry[]} entries */
function recordsOf(entries) {
  return entries.flatMap((entry) => {
    const { id, timestamp: ts, type, message, summary, customType = '', content } = entry
    /** @param {string} role @param {string} text */
    const record = (role, text) => (text.trim() ? [{ id, ts, role, text: text.trim() }] : [])
    if (type === 'message' && message && message.role !== 'system') {
      return record(message.role === 'toolResult' ? `toolResult:${message.toolName ?? ''}` : message.role, textOf(message.content))
    }
    if (type === 'compaction' || type === 'branch_summary') return record(type, summary ?? '')
    if (type === 'custom_message' && !OURS.test(customType)) return record(`custom:${customType}`, textOf(content))
    return []
  })
}

/** Position of the match, -1 without one. @param {string} query @returns {(text: string) => number} */
function finder(query) {
  const [, source, flags = ''] = /^\/(.+)\/([a-z]*)$/.exec(query) ?? []
  if (source) {
    try {
      const pattern = new RegExp(source, [...new Set(`${flags.replace(/[gy]/g, '')}i`)].join(''))
      return (text) => text.search(pattern)
    } catch {
      // Not a pattern after all.
    }
  }
  const needle = query.toLowerCase()
  return (text) => text.toLowerCase().indexOf(needle)
}

/** @param {string} text */
const oneLine = (text) => text.replace(/\s+/g, ' ')

/**
 * @param {Entry[]} entries
 * @param {{ query?: unknown, entry_id?: unknown, limit?: unknown, offset?: unknown }} args
 */
export function recall(entries, { query, entry_id: entryId, limit, offset }) {
  const records = recordsOf(entries)
  if (typeof entryId === 'string' && entryId.trim()) {
    const id = entryId.trim()
    const hit = records.find((r) => r.id === id) ?? records.find((r) => r.id.startsWith(id))
    if (!hit) return EMPTY
    const cut = hit.text.length > ENTRY_CAP ? `\n[cut: ${hit.text.length} characters in all]` : ''
    return `[${hit.role}, entry ${hit.id}, ${hit.ts}]\n${hit.text.slice(0, ENTRY_CAP)}${cut}`
  }
  const wanted = typeof query === 'string' ? query.trim() : ''
  const find = finder(wanted)
  const hits = records.map((r) => ({ ...r, at: find(r.text) })).filter((r) => r.at >= 0)
  const from = Number.isInteger(offset) ? Math.max(0, Number(offset)) : 0
  const page = hits.slice(from, from + (Number.isInteger(limit) ? Math.min(MAX_HITS, Math.max(1, Number(limit))) : 5))
  if (page.length === 0) return hits.length === 0 ? EMPTY : `${hits.length} matches, none at offset ${from}.`
  const rows = page.map(({ id, ts, role, text, at }) => {
    const start = Math.max(0, at - SHOWN)
    const end = wanted ? start + AROUND : SHOWN
    return `- [${role}, entry ${id}, ${ts}] ${start > 0 ? '...' : ''}${oneLine(text.slice(start, end))}${end < text.length ? '...' : ''}`
  })
  return [`${hits.length} matches, showing ${from + 1}-${from + page.length}:`, ...rows].join('\n')
}

/** @type {Omit<import('./types.d.ts').Tool, 'execute'>} */
export const recallTool = {
  name: RECALL,
  label: 'CompactWise recall',
  description: 'Search the full history of this session, text from before compactions included. Give a query, or an entry_id from an earlier result to read that entry.',
  promptSnippet: 'Search this session\'s history, also what was compacted away',
  promptGuidelines: [`After a compaction, look up exact errors, numbers, paths and commands with ${RECALL} instead of guessing or redoing the work.`],
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Words to find, or a /regular expression/. Without it the oldest entries are listed.' },
      entry_id: { type: 'string', description: 'Read this entry, up to 6,000 characters.' },
      limit: { type: 'number', description: 'Results per page, 5 unless given, at most 20.' },
      offset: { type: 'number', description: 'Results to skip.' },
    },
  },
}
