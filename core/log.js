/** An adapter on Claude Code reads the whole file to append, and its files end at 4 MiB. */
const ROTATE_AT = 2_000_000

/**
 * Append one JSON line to `<dataDir>/log.jsonl`. Never throws: a log that cannot be written must not
 * disturb the session.
 * @param {import('./types.d.ts').LogHost} host
 * @param {import('./types.d.ts').LogEntry} entry
 * @returns {Promise<boolean>} whether the line was written
 */
export async function writeLog(host, entry) {
  try {
    const row = { ts: new Date(host.now()).toISOString(), host: host.id, ...entry }
    await host.files.append(`${host.dataDir}/log.jsonl`, JSON.stringify(row), ROTATE_AT)
    return true
  } catch {
    return false
  }
}
