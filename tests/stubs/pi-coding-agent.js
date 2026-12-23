export const getAgentDir = () => process.env.PI_CODING_AGENT_DIR ?? ''

/** A custom message reaches the model as the user's. @param {import('../../hosts/pi/types.d.ts').Message[]} messages */
export const convertToLlm = (messages) => messages.map((message) => (message.role === 'custom' ? { ...message, role: 'user' } : message))
