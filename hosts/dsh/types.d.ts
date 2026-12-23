// The parts of dsh 0.3 the adapter uses.
export type Message = { id: string; content: unknown; source?: { kind: string } }
export type CallConfig = { provider?: string; model?: string; maxTokens?: number }
export type SessionEvent = { type: string; data?: any }

export interface DshSession {
  id: string
  header: { cwd?: string; origin?: string; delegationDepth?: number }
  requestHeader(): { config?: CallConfig; tools?: readonly unknown[] } | undefined
  deriveMessages(): readonly unknown[]
  toolHistory(): unknown
  snapshotEvents(): readonly SessionEvent[]
}

export interface Agent {
  session: DshSession
  ctx?: Context
  /** Starts a turn, now or after the current one. */
  followup(message: Message): void
  /** Joins the next step; wakes nothing. */
  inject(message: Message): void
}

export interface Engine {
  config?: {
    thresholdRatio?: number
    headroomTokens?: number
    modelPolicies?: { provider: string; model: string; thresholdRatio?: number; headroomTokens?: number }[]
  }
  /** null: nothing to compact. Rejects with a `code`: busy, cancelled, changed, summary, commit, persistence. */
  compactNow(agent: Agent, signal: AbortSignal): Promise<object | null>
}

export type PreStep = { agent: Agent; messages: readonly Message[]; step: number; signal?: AbortSignal }
export type Decision = { kind: 'reject' } | { kind: 'enter'; messages: readonly Message[] }

export interface Tool {
  name: string
  description: string
  parameters: object
  output: { schema: object; render(args: unknown, value: unknown): unknown[] }
  execute(args: unknown, exec: { agent: Agent }): Promise<string>
}
export interface Command {
  definitionId: string
  name: string
  description: string
  input?: { hint: string }
  handler(invocation: { agent: Agent; rawInput: string }): Promise<{ kind: 'success' | 'error'; text: string }>
}

export interface Context {
  on(event: 'agent/pre-step', listener: (payload: PreStep, next: () => Promise<Decision>) => Promise<Decision>, options: { prepend: boolean }): void
  on(event: 'agent/inbox/inserted' | 'agent/inbox/claimed' | 'agent/inbox/discarded', listener: (event: { agent: Agent; message: Message }) => void): void
  on(event: 'session/event', listener: (session: DshSession, event: SessionEvent) => void): void
  on(event: 'session/disposed', listener: (session: DshSession) => void): void
  on(event: 'tools/result', listener: (exec: { agent?: Agent; name: string; parent?: object }) => void): void
  /** The callback returns its own undo. */
  effect(run: () => (() => void), label: string): void
  inject(services: string[], use: (ctx: Context) => void): void
  get(service: string): any
  compaction?: Engine
  agents: { get(id: string): Agent | undefined }
  tokenMeter: {
    contextPressure(session: DshSession): { pressureTokens?: number; contextWindow?: number } | undefined
    measure(session: DshSession): { totalTokens?: number } | undefined
  }
  llm: { stream(request: object): AsyncIterable<unknown> }
  tools: { register(tool: Tool): () => void; get(name: string, agent: Agent): unknown }
  commands: { register(command: Command): () => void }
  logger?: { info?(text: string): void; warn?(text: string): void }
}
