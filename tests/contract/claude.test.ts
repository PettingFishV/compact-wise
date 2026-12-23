import { test } from 'claude-code/testing'
import { LOG, start } from '../stubs/claude-session'
import { memoryHost } from '../stubs/claude-fs.js'
import { scenarios } from './scenarios.js'

for (const s of scenarios) {
  test(`claude: ${s.name}`, async ($, on) => {
    const { files } = memoryHost(on as never)
    await s.run({ id: 'claude', start: () => start($), log: async () => files.get(LOG)?.text ?? '' })
  })
}
