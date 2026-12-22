/**
 * self_compact_recall: search in the raw session entries. Pi keeps the full
 * history but ships no search over it, and one JSONL line can hold a whole
 * tool result, so grep on the session file returns far too much.
 *
 * @module pi-self-compact/recall
 */

/** Text blocks of a message content. */
export function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
}

/**
 * Raw session records for self_compact_recall, oldest first. Includes messages
 * that were already folded into compaction summaries.
 * @param {object[]} entries - ctx.sessionManager.getEntries().
 * @returns {{id: string, ts: string, role: string, text: string}[]} records.
 */
export function collectRecallRecords(entries) {
  const out = [];
  for (const e of entries ?? []) {
    if (!e) continue;
    if (e.type === 'message' && e.message) {
      if (e.message.role === 'system') continue;
      const text = textOf(e.message.content).trim();
      if (!text) continue;
      const role = e.message.role === 'toolResult' ? `toolResult:${e.message.toolName ?? ''}` : e.message.role;
      out.push({ id: e.id, ts: e.timestamp, role, text });
    } else if (e.type === 'compaction' && typeof e.summary === 'string') {
      out.push({ id: e.id, ts: e.timestamp, role: 'compaction-summary', text: e.summary });
    } else if (e.type === 'branch_summary' && typeof e.summary === 'string') {
      out.push({ id: e.id, ts: e.timestamp, role: 'branch-summary', text: e.summary });
    } else if (e.type === 'custom_message' && typeof e.customType === 'string' && !e.customType.startsWith('self-compact')) {
      const text = textOf(e.content).trim();
      if (text) out.push({ id: e.id, ts: e.timestamp, role: `custom:${e.customType}`, text });
    }
  }
  return out;
}

/**
 * Search raw session records for the recall tool.
 * @param {object[]} entries - session entries.
 * @param {{query?: string, entry_id?: string, limit?: number, offset?: number}} args - tool args.
 * @param {object} S - strings table.
 * @returns {string} tool result text.
 */
export function searchRecall(entries, args = {}, S) {
  const records = collectRecallRecords(entries);
  const entryId = typeof args.entry_id === 'string' ? args.entry_id.trim() : '';
  if (entryId) {
    const hit = records.find((r) => r.id === entryId) ?? records.find((r) => String(r.id).startsWith(entryId));
    if (!hit) return S.recallEmpty;
    const body = hit.text.length > 6000 ? `${hit.text.slice(0, 6000)}\n… truncated (${hit.text.length} chars total)` : hit.text;
    return `[${hit.role} · entry ${hit.id} · ${hit.ts}]\n${body}`;
  }
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  const limit = Math.min(20, Math.max(1, Number.isInteger(args.limit) ? args.limit : 5));
  const offset = Math.max(0, Number.isInteger(args.offset) ? args.offset : 0);
  let regex = null;
  let needle = '';
  if (query) {
    const m = /^\/(.+)\/([a-z]*)$/.exec(query);
    if (m) {
      try {
        regex = new RegExp(m[1], m[2].replace(/g/g, '').includes('i') ? m[2].replace(/g/g, '') : `${m[2].replace(/g/g, '')}i`);
      } catch {
        regex = null;
      }
    }
    needle = query.toLowerCase();
  }
  const matches = records.filter((r) => {
    if (!query) return true;
    return regex ? regex.test(r.text) : r.text.toLowerCase().includes(needle);
  });
  if (matches.length === 0) return S.recallEmpty;
  const page = matches.slice(offset, offset + limit);
  if (page.length === 0) return `${S.recallEmpty} (${matches.length} matches, offset ${offset})`;
  const lines = [`self_compact_recall: ${matches.length} match(es), showing ${offset + 1}-${offset + page.length}:`];
  for (const r of page) {
    let snippet;
    if (!query) {
      snippet = r.text.replace(/\s+/g, ' ').slice(0, 160);
    } else {
      let pos = 0;
      if (regex) {
        const hit = regex.exec(r.text);
        pos = hit?.index ?? 0;
      } else {
        const idx = r.text.toLowerCase().indexOf(needle);
        pos = idx >= 0 ? idx : 0;
      }
      const from = Math.max(0, pos - 160);
      snippet = `${from > 0 ? '…' : ''}${r.text.slice(from, from + 360).replace(/\s+/g, ' ')}${from + 360 < r.text.length ? '…' : ''}`;
    }
    lines.push(`- [${r.role} · entry ${r.id} · ${r.ts}] ${snippet}`);
  }
  return lines.join('\n');
}
