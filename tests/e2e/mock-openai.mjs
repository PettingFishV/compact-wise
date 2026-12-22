/**
 * Scripted OpenAI-compatible mock server for the pi-self-compact e2e run.
 * Streams chat completion chunks over SSE; the script is chosen from the
 * conversation content so no real model is needed.
 */
import http from 'node:http';

const FILLER = 'filler word '.repeat(10_000); // ~120k chars ≈ 30k tokens

const messageText = (message) => {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) return message.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n');
  return '';
};

function decideScript(body) {
  const messages = body.messages ?? [];
  const all = JSON.stringify(messages);
  if (/checkpoint summary|concise checkpoint/i.test(all)) {
    return {
      kind: 'text',
      text: '## Goal\nMOCK-SUMMARY e2e milestone\n\n## Next Steps\n1. CONTINUE-CONTINUATION',
      usage: { prompt_tokens: 5_000, completion_tokens: 100 },
    };
  }
  const last = messages[messages.length - 1];
  const lastText = messageText(last);
  if (last?.role === 'tool') {
    if (lastText.includes('compact_now: scheduled')) {
      return { kind: 'text', text: 'Scheduled, ending turn.', usage: { prompt_tokens: 200_000, completion_tokens: 10 } };
    }
    if (lastText.includes('self_compact_recall')) {
      return { kind: 'text', text: 'RECALL-OK', usage: { prompt_tokens: 200_000, completion_tokens: 10 } };
    }
    return { kind: 'text', text: 'OK', usage: { prompt_tokens: all.includes('E2E-AUTO') ? 200_000 : 5_000, completion_tokens: 2 } };
  }
  // Prompt 3 first request: a hint message may be appended after the user prompt.
  // (Tool results are handled above because the last message is role tool then.)
  if (lastText.includes('self-compact self-check')) {
    return {
      kind: 'tool',
      name: 'compact_now',
      args: {
        node: 'auto milestone',
        next_step: 'reply CONTINUATION-OK and stop',
        objective: 'e2e verify autonomous node trigger',
        standing_orders: ['reply in English'],
        decisions: ['node signal came from plans/auto-node.md'],
        pending: ['none'],
        language: { chat: 'English' },
      },
      usage: { prompt_tokens: 200_000, completion_tokens: 50 },
    };
  }
  if (all.includes('E2E-RECALL')) {
    return {
      kind: 'tool',
      name: 'self_compact_recall',
      args: { query: 'E2E-FILLER', limit: 3 },
      usage: { prompt_tokens: 200_000, completion_tokens: 30 },
    };
  }
  if (lastText.includes('Context compacted')) {
    return { kind: 'text', text: 'CONTINUATION-OK', usage: { prompt_tokens: 30_000, completion_tokens: 20 } };
  }
  if (all.includes('E2E-AUTO')) {
    return {
      kind: 'tool',
      name: 'write',
      args: { path: 'plans/auto-node.md', content: '# auto node\n\nlong task milestone plan\n' },
      usage: { prompt_tokens: 200_000, completion_tokens: 30 },
    };
  }
  if (all.includes('E2E-TRIGGER') && !all.includes('compact_now: scheduled')) {
    return {
      kind: 'tool',
      name: 'compact_now',
      args: {
        node: 'e2e milestone',
        next_step: 'reply CONTINUATION-OK and stop',
        objective: 'e2e verify pi-self-compact',
        standing_orders: ['reply in English'],
        decisions: ['use the mock provider'],
        pending: ['none'],
        language: { chat: 'English' },
      },
      usage: { prompt_tokens: 200_000, completion_tokens: 50 },
    };
  }
  if (all.includes('E2E-FILLER')) {
    return { kind: 'text', text: FILLER, usage: { prompt_tokens: 1_500, completion_tokens: 30_000 } };
  }
  return { kind: 'text', text: 'OK', usage: { prompt_tokens: 1_000, completion_tokens: 2 } };
}

function sse(res, chunk) {
  res.write(`data: ${JSON.stringify(chunk)}\n\n`);
}

/**
 * Start the mock server.
 * @returns {Promise<{port: number, requests: object[], close: () => Promise<void>}>} handle.
 */
export function startMockServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (req.method === 'POST' && url.endsWith('/chat/completions')) {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw); } catch { /* keep empty */ }
        requests.push({ body });
        const script = decideScript(body);
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        const base = {
          id: `chatcmpl-mock-${requests.length}`,
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: body.model ?? 'mock-model',
        };
        if (script.kind === 'tool') {
          sse(res, { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${script.name}_1`, type: 'function', function: { name: script.name, arguments: '' } }] }, finish_reason: null }] });
          const json = JSON.stringify(script.args);
          const half = Math.ceil(json.length / 2);
          sse(res, { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: json.slice(0, half) } }] }, finish_reason: null }] });
          sse(res, { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: json.slice(half) } }] }, finish_reason: null }] });
          sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { ...script.usage, total_tokens: script.usage.prompt_tokens + script.usage.completion_tokens } });
        } else {
          const piece = script.text.slice(0, Math.min(400, script.text.length));
          sse(res, { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: piece }, finish_reason: null }] });
          if (script.text.length > piece.length) {
            sse(res, { ...base, choices: [{ index: 0, delta: { content: script.text.slice(piece.length) }, finish_reason: null }] });
          }
          sse(res, { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { ...script.usage, total_tokens: script.usage.prompt_tokens + script.usage.completion_tokens } });
        }
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    if (req.method === 'GET' && url.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `not found: ${req.method} ${url}` } }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: address.port,
        requests,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
