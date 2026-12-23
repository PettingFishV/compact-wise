// Scenarios every adapter must pass. Claude Code's test kit can import only plugin files, so the
// assertions are local.

/**
 * @typedef {object} Driver
 * @property {string} id host id
 * @property {() => Promise<void>} start load the adapter and open a session
 * @property {() => Promise<string>} log content of log.jsonl
 */

/** @type {{ name: string, run: (driver: Driver) => Promise<void> }[]} */
export const scenarios = [
  {
    name: 'a start writes one log line through core',
    async run(d) {
      await d.start()
      const rows = parse(await d.log())
      equal(rows.length, 1, 'rows')
      equal(rows[0].host, d.id, 'host')
      equal(rows[0].result, 'loaded', 'result')
      equal(new Date(rows[0].ts).toISOString(), rows[0].ts, 'ts')
    },
  },
  {
    name: 'a second start keeps the first line',
    async run(d) {
      await d.start()
      await d.start()
      equal(parse(await d.log()).length, 2, 'rows')
    },
  },
]

/** @param {string} text */
const parse = (text) => text.split('\n').filter(Boolean).map((line) => JSON.parse(line))

/**
 * @param {unknown} got
 * @param {unknown} want
 * @param {string} what
 */
function equal(got, want, what) {
  if (got !== want) throw new Error(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
}
