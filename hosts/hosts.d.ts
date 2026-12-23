// The parts of the host APIs the adapters use. The hosts are not dev dependencies: each is a full
// application, and Claude Code publishes its types only inside the CLI.

declare module 'claude-code' {
  export interface Timer { cancel(): void }
  export interface ModelUsage {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens: number
    cache_creation_input_tokens: number
  }
  export type TurnUsage = ModelUsage & { model: string }
  export interface SessionMessage { role: 'user' | 'assistant'; text: string }
  export type SessionCompactResult =
    | { skip?: undefined; messages: readonly SessionMessage[]; tokensBefore?: number; tokensAfter?: number }
    | { skip: string }

  export interface Dollar {
    clock: {
      sleep(ms: number): Promise<void>
      after(ms: number, run: () => void): Timer
    }
    env: { get(name: string): Promise<string | undefined> }
    fs: {
      exists(path: string): Promise<boolean>
      stat(path: string): Promise<{ version?: number }>
      read(path: string): Promise<string>
      write(path: string, data: string): Promise<void>
      write(path: string, data: string, options: { ifVersion: number }): Promise<{ isSet: boolean }>
      rename(from: string, to: string): Promise<void>
      remove(path: string): Promise<void>
    }
    session: {
      id(): Promise<string>
      root(): Promise<string>
      model(): Promise<string>
      info(): Promise<{ transcriptPath: string }>
      messages(): Promise<SessionMessage[]>
      usage(args?: { breakdown: 'summary' }): Promise<{ context: { tokens?: number; window: number; breakdown?: { maxTokens: number } } }>
      compact(args: { instructions: string }): Promise<SessionCompactResult>
    }
    model: {
      fork(request: { prompt: string }, options: { signal: AbortSignal }): Promise<
        { isAnswered: true; text: string; usage: ModelUsage } | { isAnswered: false; reason: string }>
    }
    prompt: { submit(args: { text: string }): Promise<{ drop?: string }> }
    command: {
      run(args: { command: string; args: string }): Promise<{ text?: string }>
      register(spec: { name: string; description: string; argumentHint?: string }): Promise<unknown>
    }
    tool: { register(spec: { name: string; description: string; inputSchema: object; isDeferred: boolean }): Promise<{ tool: string }> }
    ui: {
      ask(question: string, options: { options: string[]; header: string }): Promise<string>
      status(text: string | undefined): void
      toast(text: string, options?: { timeoutMs: number }): void
    }
  }

  /** `agentId`: a subagent's; absent on the main loop. */
  type Loop = { agentId?: string }
  export type SessionCompactInput = Loop & { trigger: 'manual' | 'auto' | 'plugin' | 'precompute'; instructions?: string }
  type ToolCallResult = { deny?: string; result?: unknown; text?: string; context?: readonly string[] }
  type StopResult = { block?: string; preventContinuation?: boolean; stopReason?: string }
  type Events = {
    'session.start': [{ isInteractive: boolean }, unknown]
    'session.end': [{ reason: string }, unknown]
    'session.state': [{ status: 'busy' | 'waiting' | 'idle' }, unknown]
    'session.stop': [{ source: string }, unknown]
    'session.compact': [SessionCompactInput, SessionCompactResult]
    'prompt.submit': [{ text: string; origin: { kind: string }; turnId?: string; command?: { name: string }; context?: readonly string[] }, unknown]
    'turn.start': [Loop & { text: string; turnId: string }, unknown]
    'turn.complete': [Loop & { isAborted: boolean }, unknown]
    'tool.call': [Loop & { tool: string }, ToolCallResult]
    'classic.Stop': [{ agent_id?: string }, StopResult]
  }
  type StepResult = { usage: TurnUsage | null }
  type CommandHook = ($: Dollar, e: { args: string }) => Promise<{ text: string }>
  interface On {
    <E extends keyof Events>(event: E, hook: ($: Dollar, e: Events[E][0], next: (e: Events[E][0]) => Promise<Events[E][1]>) => Promise<Events[E][1]>): void
    (event: 'turn.step', hook: (
      $: Dollar, e: Loop & { messageCount: number }, next: (e: object) => AsyncGenerator<unknown, StepResult>,
    ) => AsyncGenerator<unknown, StepResult>): void
    (event: 'command.run', matcher: { command: string }, hook: CommandHook): void
  }
  export type Register = (on: On, options?: Record<string, unknown>) => void
}

declare module '@deepseek-ai/dsh-llm' {
  export function createUserMessage(input: { content: object[]; source: object }): { id: string; content: unknown; source: { kind: string } }
  export class BlockAssembler {
    push(chunk: unknown): void
    blocks(): { type: string; text?: string }[]
    finish: { kind: string; failure?: { message?: string } }
    usage?: { inputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; outputTokens?: number }
  }
}

declare module '@earendil-works/pi-coding-agent' {
  export function getAgentDir(): string
  /** The messages as a provider gets them. */
  export function convertToLlm(messages: import('./pi/types.d.ts').Message[]): import('./pi/types.d.ts').Message[]
}

declare module '@earendil-works/pi-ai' {
  type Message = import('./pi/types.d.ts').Message
  /** The system messages of a transcript replayed into one. */
  export function getCurrentSystemMessage(messages: Message[]): Message | undefined
  export function getCurrentSystemPrompt(messages: Message[]): string
}
