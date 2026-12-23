import { test } from 'claude-code/testing'
import { claudeEngine } from '../stubs/claude-engine'
import { scenarios } from './scenarios.js'

for (const s of scenarios) {
  test(`claude: ${s.name}`, async ($, on) => {
    const { start, log, talk } = claudeEngine($, on)
    await s.run({ id: 'claude', start, log, talk: talk as never })
  })
}
