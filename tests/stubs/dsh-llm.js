// Stand-in for @deepseek-ai/dsh-llm. A stream chunk is `{ text }`, `{ usage }` or `{ finish }`.
let made = 0

/** @param {{ content: unknown, source: { kind: string } }} message */
export const createUserMessage = (message) => {
  made += 1
  return { id: `m${made}`, role: 'user', ...message }
}

export class BlockAssembler {
  /** @type {{ type: string, text: string }[]} */
  #blocks = []
  /** @type {{ kind: string, failure?: { message: string } }} */
  finish = { kind: 'incomplete' }
  /** @type {Record<string, number> | undefined} */
  usage

  /** @param {{ text?: string, usage?: Record<string, number>, finish?: { kind: string } }} chunk */
  push({ text, usage, finish }) {
    if (text !== undefined) this.#blocks.push({ type: 'text', text })
    if (usage) this.usage = usage
    if (finish) this.finish = finish
  }

  blocks() {
    return this.#blocks
  }
}
