// @ts-nocheck -- uses host APIs that hosts/hosts.d.ts leaves out
import fs from 'node:fs'

export default function probe(pi) {
  pi.registerTool({
    name: 'probe',
    label: 'Probe',
    description: 'Probe tool with a plain JSON Schema',
    parameters: {
      type: 'object',
      properties: {
        n: { type: 'integer', minimum: 1, description: 'A count' },
        mode: { type: 'string', enum: ['a', 'b'] },
        note: { type: 'string' },
      },
      required: ['n', 'mode'],
      additionalProperties: false,
    },
    async execute(_id, params) {
      fs.appendFileSync(process.env.PROBE_OUT, `${JSON.stringify(params)}\n`)
      return { content: [{ type: 'text', text: 'probed' }], details: {} }
    },
  })
}
