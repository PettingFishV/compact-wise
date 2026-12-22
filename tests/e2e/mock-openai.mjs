/**
 * Scripted OpenAI-compatible mock server for the pi-self-compact e2e run.
 * Streams chat completion chunks over SSE; the answer follows from what the
 * conversation says since the last assistant message.
 */
import http from 'node:http';

const FILLER = 'filler word '.repeat(10_000); // ~120k chars, ~30k tokens
export const JUDGE_MARK = 'exactly COMPACT or WAIT';
export const NOTE_MARK = 'JUDGE-NOTE-42';

export const messageText = (message) => {
  if (typeof message?.content === 'string') return message.content;
  if (Array.isArray(message?.content)) return message.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n');
  return '';
};

/** Text of everything after the last assistant message. */
export const newText = (messages) => messages.slice(messages.findLastIndex((m) => m.role === 'assistant') + 1)
  .filter((m) => m.role !== 'system' && m.role !== 'developer').map(messageText).join('\n');

const say = (text, prompt, cached = 0) => ({
  text, usage: { prompt_tokens: prompt, completion_tokens: 10, prompt_tokens_details: { cached_tokens: cached } },
});
const call = (name, args, prompt) => ({ name, args, usage: { prompt_tokens: prompt, completion_tokens: 50 } });

function decide(messages, verdict) {
  if (/checkpoint summary|concise checkpoint/i.test(JSON.stringify(messages))) return say('## Goal\nMOCK-SUMMARY e2e', 5_000);
  const text = newText(messages);
  if (text.includes(JUDGE_MARK)) return say(verdict, 200_100, 200_000);
  if (text.includes('Context compacted')) return say('CONTINUATION-OK', 30_000);
  if (messages.at(-1)?.role === 'tool') {
    if (text.includes('Call compact_now at the next safe step')) {
      return call('compact_now', {
        node: 'e2e milestone', next_step: 'reply CONTINUATION-OK and stop', objective: 'e2e', standing_orders: ['reply in English'],
        pending: ['none'], language: { chat: 'English' },
      }, 200_000);
    }
    return say(text.includes('self_compact_recall') ? 'RECALL-OK' : 'OK', 30_000);
  }
  if (text.includes('E2E-RECALL')) return call('self_compact_recall', { query: 'E2E-FILLER', limit: 3 }, 30_000);
  if (text.includes('E2E-WORK')) return call('write', { path: 'notes.md', content: '# step 1\n' }, 200_000);
  if (text.includes('E2E-FILLER')) return say(FILLER, 1_500);
  // "E2E-SIZE 200000": answer with that context size.
  return say('OK', Number(/E2E-SIZE (\d+)/.exec(text)?.[1] ?? 1_000));
}

/**
 * Start the mock server.
 * @param {string} [verdict] - answer to the private question.
 * @returns {Promise<{port: number, requests: {body: object}[], close: () => Promise<void>}>} handle.
 */
export async function startMockServer(verdict = 'WAIT: not scripted') {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `not found: ${req.method} ${req.url}` } }));
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ body });
    const script = decide(body.messages ?? [], verdict);
    const base = { id: `chatcmpl-${requests.length}`, object: 'chat.completion.chunk', created: 1, model: body.model };
    const send = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    if (script.name) {
      send({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: script.name, arguments: JSON.stringify(script.args) } }] });
    } else {
      send({ role: 'assistant', content: script.text });
    }
    const { usage } = script;
    send({}, script.name ? 'tool_calls' : 'stop', { usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } });
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { port: server.address().port, requests, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }) };
}
