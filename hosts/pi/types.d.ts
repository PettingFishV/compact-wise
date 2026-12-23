// The parts of Pi 1.10 the adapter uses.
export type Block = { type: string; text?: string }
export type Message = {
  role: string
  content: string | Block[]
  timestamp?: number
  toolName?: string
  // system
  toolsAdded?: { name: string }[]
  toolsRemoved?: { name: string }[]
  // assistant
  provider?: string
  model?: string
  responseModel?: string
  thinkingLevel?: string
  stopReason?: string
  errorMessage?: string
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number }
}
export type Entry = { type: string; id: string; timestamp?: string; message?: Message; summary?: string; customType?: string; content?: string | Block[] }
export type Model = { provider: string; id: string; contextWindow: number; cost?: { input: number; cacheRead: number } }

export interface Settings {
  compaction?: CompactionSettings & { modelOverrides?: Record<string, CompactionSettings> }
  images?: { blockImages?: boolean }
  thinkingBudgets?: object
  transport?: string
  'compact-wise'?: Record<string, unknown>
}
export type CompactionSettings = { reserveTokens?: number; keepRecentTokens?: number }

export interface Context {
  mode: 'tui' | 'rpc' | 'json' | 'print'
  hasUI: boolean
  ui: {
    setStatus(key: string, text: string | undefined): void
    notify(text: string, level: 'info' | 'warning'): void
    confirm(title: string, text: string): Promise<boolean>
  }
  sessionManager: {
    getSessionId(): string
    getCwd(): string
    getSessionFile(): string | undefined
    getBranch(): Entry[]
    getEntries(): Entry[]
  }
  modelRegistry: {
    find(provider: string | undefined, id: string | undefined): Model | undefined
    streamSimple(model: Model, request: { messages: object[] }, options: object): { result(): Promise<Message> }
  }
  model?: Model
  thinkingLevel?: string
  isIdle(): boolean
  abort(): void
  getContextUsage(): { tokens: number | null; contextWindow: number } | undefined
  getSystemPrompt(): string
  compact(options: { customInstructions?: string; onComplete: () => void; onError: (error: Error) => void }): void
}

export type Tool = {
  name: string
  label: string
  description: string
  promptSnippet?: string
  promptGuidelines?: string[]
  parameters: object
  execute(id: string, args: any, signal: AbortSignal | undefined, onUpdate: unknown, ctx: Context): Promise<{ content: Block[]; details: unknown; terminate?: boolean }>
}

export interface Events {
  session_start: object
  session_shutdown: object
  session_tree: object
  model_select: object
  input: { text: string; source: 'interactive' | 'rpc' | 'extension' }
  user_bash: object
  before_agent_start: { messageType: 'user' | 'custom'; prompt?: string; systemPromptOptions?: { hiddenTools?: readonly string[] } }
  agent_start: object
  context_with_system: { messages: Message[] }
  turn_end: { message: Message; toolResults: Message[] }
  tool_result: { toolName: string; parentToolCallId?: string; content: Block[]; structuredContent?: unknown }
  agent_settled: { aborted: boolean }
  session_before_compact: { preparation: { firstKeptEntryId: string; tokensBefore: number }; signal?: AbortSignal }
  session_compact: { compactionEntry?: { tokensBefore?: number } }
  session_compact_failed: object
}

export interface Api {
  on<K extends keyof Events>(event: K, handler: (event: Events[K], ctx: Context) => unknown): void
  registerTool(tool: Tool): void
  registerCommand(name: string, command: { description: string; handler(args: string, ctx: Context): Promise<void> }): void
  getActiveTools(): string[]
  setActiveTools(names: string[]): void
  getAllTools(): { name: string; description: string; parameters: object }[]
  getSettings(): Settings | undefined
  sendMessage(message: { customType: string; content: string; display: boolean }, options: { deliverAs: 'followUp'; triggerTurn: true }): void
  appendUsage(row: { kind: string; provider?: string; model?: string; usage: object }): void
}
