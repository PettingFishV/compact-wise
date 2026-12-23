import { strings } from './strings.js'

export const TOOL = 'compact_now'

/**
 * The compact_now tool as plain JSON Schema; undefined when the plugin is off, so no tool text is paid for.
 * `required` names only what core refuses a call for: Pi validates before core sees the arguments, and
 * any other missing field would cost a round trip.
 * @param {Pick<import('./types.d.ts').Config, 'enabled' | 'language'>} config
 */
export function compactTool({ enabled, language }) {
  if (!enabled) return undefined
  const t = strings(language).tool
  /** @param {string} description */
  const text = (description) => ({ type: 'string', description })
  /** @param {string} description */
  const list = (description) => ({ type: 'array', items: { type: 'string' }, description })
  return {
    name: TOOL,
    description: t.description,
    parameters: {
      type: 'object',
      properties: {
        node: text(t.node),
        next_step: text(t.next_step),
        objective: text(t.objective),
        standing_orders: list(t.standing_orders),
        decisions: list(t.decisions),
        artifacts: list(t.artifacts),
        pending: list(t.pending),
        done: list(t.done),
        drop: list(t.drop),
        lessons: list(t.lessons),
        language: {
          type: 'object',
          description: t.language,
          properties: { chat: { type: 'string' }, outputs: { type: 'array', items: { type: 'string' } } },
        },
        user_requested: { type: 'boolean', description: t.user_requested },
      },
      required: ['node', 'next_step'],
    },
  }
}
