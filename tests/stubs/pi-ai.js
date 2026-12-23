/** @typedef {import('../../hosts/pi/types.d.ts').Message} Message */

/** Pi's replay of the system messages, without prompt sections. @param {Message[]} messages @returns {Message | undefined} */
export function getCurrentSystemMessage(messages) {
  const own = messages.filter((message) => message.role === 'system')
  if (own.length === 0) return undefined
  /** @type {Map<string, { name: string }>} */
  const tools = new Map()
  for (const { toolsAdded = [], toolsRemoved = [] } of own) {
    for (const { name } of toolsRemoved) tools.delete(name)
    for (const tool of toolsAdded) tools.set(tool.name, tool)
  }
  return {
    role: 'system',
    content: own.map((message) => message.content).filter(Boolean).join('\n\n'),
    ...(tools.size > 0 && { toolsAdded: [...tools.values()] }),
    timestamp: own[0].timestamp,
  }
}

/** @param {Message[]} messages */
export const getCurrentSystemPrompt = (messages) => String(getCurrentSystemMessage(messages)?.content ?? '')
