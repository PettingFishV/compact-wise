// Contracts between core/ and hosts/. Core gets time, files and the model only through these.

export interface Files {
  read(path: string): Promise<string | undefined>
  /** Replaces the file in one step: a reader sees the old text or the new, never part of it. */
  write(path: string, text: string): Promise<void>
  /** Read, change, write without losing a concurrent writer's change. On Claude Code a reader can see part of it. */
  update(path: string, change: (old: string | undefined) => string): Promise<void>
  /** Appends `line` and a newline, creating the file and its directories. */
  append(path: string, line: string): Promise<void>
}

export interface Host {
  id: 'claude' | 'dsh' | 'pi'
  caps: {
    /** The summarizer takes instructions (dsh: false). */
    instructions: boolean
    /** A yes/no dialog exists. */
    confirm: boolean
    learnFromHostCompaction: boolean
  }
  now(): number
  /** Returns cancel. */
  after(ms: number, run: () => void): () => void
  files: Files
  dataDir: string
}

/** The part of Host that logging needs. */
export type LogHost = Pick<Host, 'id' | 'now' | 'dataDir'> & { files: Pick<Files, 'append'> }
export type LogEntry = { result: string } & Record<string, unknown>

export interface Session {
  id: string
  project: string
  interactive: boolean
  subagent: boolean
  usage(): Promise<Usage | undefined>
  /** Real people only, injected text removed. */
  userTexts(): Promise<{ first?: string; recent: string[] }>
  /** undefined when the host keeps it verbatim. */
  lastAnswer(): Promise<string | undefined>
  /** Private question on the cached prefix; undefined when there is no answer, whose cost is then unknown. */
  ask(question: string, signal: AbortSignal): Promise<{ text: string; usage?: AskUsage } | undefined>
  compact(req: CompactRequest): Promise<CompactResult>
  /** Starts a turn. */
  submit(text: string): Promise<void>
  confirm?(text: string): Promise<boolean>
  status?(view: StatusView | undefined): void
  notify?(text: string, level: 'info' | 'warn'): void
  /** How the model finds text from before the compaction. */
  historyHint(): string | undefined
}

export type Usage = {
  tokens: number
  /** Where the host itself would compact. */
  limit: number
  /** Denominator of the percentage the host shows. */
  shownOf: number
  price?: { cacheRead: number; input: number; output: number }
}
export type AskUsage = { input: number; cacheRead: number; cacheWrite: number; output: number }
export type StatusView = { state: 'queued' | 'compacting'; node?: string }

export type CompactRequest = {
  kind: 'quiet' | 'handoff'
  instructions?: string
  note?: string
  handoffFile?: string
  signal: AbortSignal
}
export type CompactResult =
  | { ok: true; before: number; after?: number }
  | { ok: false; retry: boolean; aborted: boolean; reason: string }

/** One per session. Methods never throw: a failure is logged and the session goes on. */
export interface SessionControl {
  turnStart(by: 'person' | 'plugin' | 'other'): void
  /** Steer line to add, if any. */
  step(usage: Usage): string | undefined
  /** Lines to append to the result. */
  toolResult(name: string): string[]
  /** Arms the quiet timer or runs the queue. */
  turnEnd(end: { aborted: boolean }): void
  /** Context lines for that prompt. */
  personPrompt(text: string): string[]
  compactNow(args: unknown): Promise<{ ok: boolean; text: string }>
  hostCompacted(event: { before?: number; after?: number; precompute?: boolean }): void
  /** For host-started compactions. */
  autoInstructions(): Promise<string | undefined>
  /** /evercontext [now] */
  command(arg: string): Promise<string>
  close(): void
}
