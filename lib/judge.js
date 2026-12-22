/**
 * The private question: may this context be compacted now?
 *
 * Pi has no fork call. The closest supported one is
 * ctx.modelRegistry.streamSimple(): the request of the last turn is rebuilt
 * from the transcript Pi sent, the answer and the question go behind it, and
 * the same model, thinking level and session id are used, so the provider
 * serves the prefix from its cache. Nothing is written to the session.
 *
 * @module pi-self-compact/judge
 */
import { convertToLlm } from '@earendil-works/pi-coding-agent';
import { getCurrentSystemMessage, getCurrentSystemPrompt } from '@earendil-works/pi-ai';

/** Chars of the model's notes handed to the summarizer. */
export const NOTES_CAP = 2_500;
const JUDGE_TIMEOUT_MS = 120_000;
const IMAGE_OFF = 'Image reading is disabled.';

/**
 * Read the model's answer.
 * @param {string} text - answer.
 * @returns {{compact: boolean, reason: string, notes: string} | undefined} undefined when it names neither verdict.
 */
export function parseVerdict(text) {
  const [first = '', ...rest] = String(text ?? '').trim().split('\n');
  const m = /^[\s*`#]*(COMPACT|WAIT)\b[\s*`]*[:：]?[\s*`]*(.*)$/.exec(first);
  if (!m) return undefined;
  return { compact: m[1] === 'COMPACT', reason: m[2].trim(), notes: rest.join('\n').trim().slice(0, NOTES_CAP) };
}

/**
 * Pi changes the transcript twice after the context_with_system hook: a prompt forced by a before_agent_start handler
 * becomes the only system message, and declarations hidden by a tool loadout are removed. Repeat both, or the prefix
 * misses the cache.
 * @param {object[]} messages - event.messages of context_with_system.
 * @param {{prompt?: string, hidden?: readonly string[]}} o - effective system prompt and hidden tool names.
 * @returns {object[]} the transcript as sent.
 */
export function sentTranscript(messages, { prompt, hidden = [] } = {}) {
  let out = messages;
  if (hidden.length > 0) {
    out = out.map((m) => {
      if (m.role !== 'system' || (!m.toolsAdded && !m.toolsRemoved)) return m;
      const { toolsAdded, toolsRemoved, ...next } = m;
      for (const [key, tools] of Object.entries({ toolsAdded, toolsRemoved })) {
        const visible = tools?.filter((tool) => !hidden.includes(tool.name)) ?? [];
        if (visible.length > 0) next[key] = visible;
      }
      return next;
    });
  }
  if (prompt !== undefined && prompt !== getCurrentSystemPrompt(out)) {
    const current = getCurrentSystemMessage(out);
    const head = { role: 'system', content: prompt, timestamp: current?.timestamp ?? Date.now() };
    if (current?.toolsAdded) head.toolsAdded = current.toolsAdded;
    out = [head, ...out.filter((m) => m.role !== 'system')];
  }
  return out;
}

/** Same replacement Pi makes for images.blockImages. */
function withoutImages(message) {
  if ((message.role !== 'user' && message.role !== 'toolResult') || !Array.isArray(message.content)) return message;
  if (!message.content.some((c) => c.type === 'image')) return message;
  const content = message.content
    .map((c) => (c.type === 'image' ? { type: 'text', text: IMAGE_OFF } : c))
    .filter((c, i, all) => !(c.type === 'text' && c.text === IMAGE_OFF && i > 0 && all[i - 1].type === 'text' && all[i - 1].text === IMAGE_OFF));
  return { ...message, content };
}

/**
 * Ask once.
 * @param {object} o - registry (ctx.modelRegistry), model, transcript, question, reasoning, sessionId, settings (pi.getSettings()), signal.
 * @returns {Promise<{verdict?: object, error?: string, answered: boolean, message?: object}>} outcome; never rejects.
 */
export async function askModel({ registry, model, transcript, question, reasoning, sessionId, settings, signal }) {
  try {
    let messages = convertToLlm(transcript);
    if (settings?.images?.blockImages) messages = messages.map(withoutImages);
    messages = [...messages, { role: 'user', content: [{ type: 'text', text: question }], timestamp: Date.now() }];
    const message = await registry.streamSimple(model, { messages }, {
      sessionId,
      reasoning: reasoning === 'off' ? undefined : reasoning,
      thinkingBudgets: settings?.thinkingBudgets,
      transport: settings?.transport,
      // A side request must not replace the conversation's provider-side thread.
      disableContinuation: true,
      signal: AbortSignal.any([signal, AbortSignal.timeout(JUDGE_TIMEOUT_MS)]),
    }).result();
    if (message.stopReason === 'error' || message.stopReason === 'aborted') {
      return { error: message.errorMessage ?? message.stopReason, answered: false, message };
    }
    const text = message.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const verdict = parseVerdict(text);
    return verdict ? { verdict, answered: true, message } : { error: `no verdict (${message.stopReason})`, answered: true, message };
  } catch (error) {
    return { error: String(error?.message ?? error), answered: false };
  }
}
