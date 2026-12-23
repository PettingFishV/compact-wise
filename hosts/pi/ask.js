import { convertToLlm } from '@earendil-works/pi-coding-agent'
import { getCurrentSystemMessage, getCurrentSystemPrompt } from '@earendil-works/pi-ai'
import { textOf } from './recall.js'

/** @typedef {import('./types.d.ts').Message} Message */
/** @typedef {import('./types.d.ts').Context} Context */

/**
 * The last main request and what came back.
 * @typedef {object} Sent
 * @property {Message[]} messages as `context_with_system` saw them
 * @property {string} prompt
 * @property {readonly string[]} hidden tools
 * @property {Message} [answer]
 * @property {Message[]} [results] of its tools
 */

const IMAGE_OFF = 'Image reading is disabled.'

/**
 * Pi changes the messages twice after `context_with_system`: it takes out hidden tools, and a prompt forced by a
 * handler becomes the only system message. Without the same changes the prefix misses the cache.
 * @param {Sent} sent
 */
export function asSent({ messages, prompt, hidden }) {
  /** @param {Message['toolsAdded']} tools */
  const visible = (tools) => {
    const kept = tools?.filter((tool) => !hidden.includes(tool.name))
    return kept?.length ? kept : undefined
  }
  const shown = hidden.length === 0 ? messages : messages.map((message) => {
    if (message.role !== 'system' || !(message.toolsAdded || message.toolsRemoved)) return message
    const { toolsAdded, toolsRemoved, ...rest } = message
    const [added, removed] = [visible(toolsAdded), visible(toolsRemoved)]
    return { ...rest, ...(added && { toolsAdded: added }), ...(removed && { toolsRemoved: removed }) }
  })
  if (prompt === getCurrentSystemPrompt(shown)) return shown
  const current = getCurrentSystemMessage(shown)
  const head = { role: 'system', content: prompt, timestamp: current?.timestamp, ...(current?.toolsAdded && { toolsAdded: current.toolsAdded }) }
  return [head, ...shown.filter((message) => message.role !== 'system')]
}

/** What Pi does for `images.blockImages`. @param {Message} message @returns {Message} */
function withoutImages(message) {
  const { role, content } = message
  if (!['user', 'toolResult'].includes(role) || !Array.isArray(content)) return message
  const isOff = (/** @type {import('./types.d.ts').Block | undefined} */ block) => block?.type === 'text' && block.text === IMAGE_OFF
  return {
    ...message,
    content: content
      .map((block) => (block.type === 'image' ? { type: 'text', text: IMAGE_OFF } : block))
      .filter((block, i, all) => !(isOff(block) && isOff(all[i - 1]))),
  }
}

/**
 * Pi has no call for a side question. This is the last request with its answer and the question behind it, for the same
 * model, thinking level and session id, so the provider reads the prefix from its cache.
 * @param {Context} ctx
 * @param {import('./types.d.ts').Settings} settings
 * @param {Sent} sent
 * @param {string} question
 * @param {AbortSignal} signal
 * @returns {Promise<Message>}
 */
export async function askPrivately(ctx, settings, sent, question, signal) {
  const { answer, results = [] } = sent
  // A virtual model answers under the name of the one it chose.
  const model = ctx.modelRegistry.find(answer?.provider, answer?.model) ?? ctx.model
  if (!model) throw new Error('no model')
  const llm = convertToLlm([...asSent(sent), ...(answer ? [answer] : []), ...results])
  const reasoning = answer?.thinkingLevel ?? ctx.thinkingLevel
  const reply = await ctx.modelRegistry.streamSimple(model, {
    messages: [
      ...(settings.images?.blockImages ? llm.map(withoutImages) : llm),
      { role: 'user', content: [{ type: 'text', text: question }], timestamp: Date.now() },
    ],
  }, {
    sessionId: ctx.sessionManager.getSessionId(),
    reasoning: reasoning === 'off' ? undefined : reasoning,
    thinkingBudgets: settings.thinkingBudgets,
    transport: settings.transport,
    // Else it replaces the conversation's thread at the provider.
    disableContinuation: true,
    signal,
  }).result()
  if (reply.stopReason !== 'stop') throw new Error(reply.errorMessage ?? `the answer ended with ${reply.stopReason}`)
  return { ...reply, content: textOf(reply.content) }
}
