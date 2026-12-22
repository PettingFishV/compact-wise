/**
 * Offline stand-ins for the parts of Pi that lib/judge.js imports. The e2e run uses the real ones.
 */
export const convertToLlm = (messages) => messages.filter((m) => m.role !== 'custom');

const systems = (messages) => messages.filter((m) => m.role === 'system');
export const getCurrentSystemPrompt = (messages) => systems(messages).map((m) => m.content).join('\n');
export const getCurrentSystemMessage = (messages) => {
  const all = systems(messages);
  if (all.length === 0) return undefined;
  return { role: 'system', content: getCurrentSystemPrompt(messages), toolsAdded: all.flatMap((m) => m.toolsAdded ?? []), timestamp: 1 };
};
