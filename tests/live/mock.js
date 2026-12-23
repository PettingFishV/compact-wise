// Scripted local model on the OpenAI and the Anthropic streaming APIs.
import http from 'node:http'

/**
 * @typedef {{ text?: string, tool?: { name: string, args: unknown }, stallMs?: number, tokens?: number, status?: number }} Reply
 *   stallMs: silence between the text and the end of the stream, or before the HTTP error; tokens: size of the request in the reported usage;
 *   status: an HTTP error instead of an answer
 * @typedef {{ path: string, body: any, closedEarly: boolean, at: number }} Request
 */

export const USAGE = { input: 10, cacheRead: 90, output: 5 }

/** @param {Reply} reply @returns {[unknown[], unknown[]]} events before and after the stall */
function openai({ text = 'ok', tool, tokens = USAGE.input + USAGE.cacheRead }) {
  const base = { id: 'mock', object: 'chat.completion.chunk', created: 0, model: 'mock-model' }
  const delta = tool
    ? { role: 'assistant', tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] }
    : { role: 'assistant', content: text }
  const usage = {
    prompt_tokens: tokens, completion_tokens: USAGE.output, total_tokens: tokens + USAGE.output,
    prompt_tokens_details: { cached_tokens: tokens - USAGE.input },
  }
  return [
    [{ ...base, choices: [{ index: 0, delta, finish_reason: null }] }],
    [{ ...base, choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] }, { ...base, choices: [], usage }, '[DONE]'],
  ]
}

/** @param {Reply} reply @param {string} model @returns {[unknown[], unknown[]]} */
function anthropic({ text = 'ok', tool, tokens = USAGE.input + USAGE.cacheRead }, model) {
  const usage = { input_tokens: USAGE.input, cache_read_input_tokens: tokens - USAGE.input, cache_creation_input_tokens: 0, output_tokens: 1 }
  return [
    [
      { type: 'message_start', message: { id: 'msg_mock', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } },
      { type: 'content_block_start', index: 0, content_block: tool ? { type: 'tool_use', id: `toolu_${Date.now()}`, name: tool.name, input: {} } : { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.args) } : { type: 'text_delta', text } },
    ],
    [
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { ...usage, output_tokens: USAGE.output } },
      { type: 'message_stop' },
    ],
  ]
}

/** @param {any} event */
const sse = (event) => `${event.type ? `event: ${event.type}\n` : ''}data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`

/**
 * @param {(request: Request, index: number) => Reply} [script]
 * @returns {Promise<{ url: string, requests: Request[], close: () => void }>}
 */
export function startMock(script = () => ({})) {
  /** @type {Request[]} */
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const path = req.url ?? ''
      const isAnthropic = path.startsWith('/v1/messages')
      if (req.method !== 'POST' || !(isAnthropic || path.endsWith('/chat/completions'))) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}')
        return
      }
      const request = { path, body: JSON.parse(raw), closedEarly: false, at: Date.now() }
      requests.push(request)
      const reply = script(request, requests.length - 1)
      const { status } = reply
      if (status) {
        setTimeout(() => {
          res.writeHead(status, { 'content-type': 'application/json' })
            .end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: reply.text ?? 'mock refusal' } }))
        }, reply.stallMs ?? 0)
        return
      }
      const [head, tail] = isAnthropic ? anthropic(reply, request.body.model) : openai(reply)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(head.map(sse).join(''))
      const timer = setTimeout(() => res.end(tail.map(sse).join('')), reply.stallMs ?? 0)
      res.on('close', () => {
        clearTimeout(timer)
        request.closedEarly = !res.writableEnded
      })
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
      resolve({ url: `http://127.0.0.1:${port}`, requests, close: () => { server.close(); server.closeAllConnections() } })
    })
  })
}
