// Contracts between core/ and hosts/. Core gets time, files and the model only through these.

/** Paths use `/`. Every method creates missing directories where it needs them. */
export interface Files {
  read(path: string): Promise<string | undefined>
  /**
   * Replaces the file in one step: a reader sees the old text or the new, never part of it.
   * On Windows the rename fails with EPERM while a reader has the target open: retry it, about 10, 20, 30 ms apart.
   */
  write(path: string, text: string): Promise<void>
  /**
   * Read, change, write without losing a concurrent writer's change; needs the same retries as `write`.
   * `change` may run more than once. On Claude Code a reader can see part of the file.
   */
  update(path: string, change: (old: string | undefined) => string): Promise<void>
  /** Appends `line` and a newline. A file past `rotateAt` bytes is first moved to `<name>.1.<ext>`, replacing the older one. */
  append(path: string, line: string, rotateAt: number): Promise<void>
}

export interface Host {
  id: 'claude' | 'dsh' | 'pi'
  caps: {
    /** The summarizer takes instructions (dsh: false). */
    instructions: boolean
    /** Characters of each tool result the summarizer sees, when it cuts them (Pi). */
    toolResultChars?: number
    /** `after` of a compaction is the exact size of the next request (dsh); else the next `step` is measured. */
    exactAfter: boolean
    /** False when the host's own compaction keeps another tail than ours, so its size says nothing about ours (dsh). */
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
export type LogEntry = { result: LogResult } & Record<string, unknown>
export type LogResult =
  | 'loaded' | 'config-invalid' | 'error'
  // compact_now
  | `denied:${'inactive' | 'busy' | 'missing' | 'no-usage' | 'below-floor' | 'declined' | 'interrupted' | 'write'}`
  | 'queued' | 'replaced' | 'retry' | 'done' | 'preempted' | 'failed' | 'aborted' | 'stale' | 'closed' | 'continued' | 'resumed'
  // quiet compaction
  | `judge:${'compact' | 'wait' | 'unclear' | 'failed' | 'void'}`
  | 'quiet' | 'quiet:failed'
  | 'steer' | 'p-sample' | 'host-compact'

export type Lang = 'en' | 'zh'

export interface Config {
  /** False: no tool, no quiet compaction, no steer line. */
  enabled: boolean
  /** Ask the model at quiet moments, and compact when it agrees. */
  quietCompact: boolean
  quietAfterMin: number
  /** Lines above P in thousand tokens; undefined: 70 and 130, scaled by the model's price. */
  quietGainK: number | undefined
  steerGainK: number | undefined
  /**
   * Language of our texts, and of the chat unless compact_now names another. An adapter passes it only when
   * the user set it: undefined means English texts and a detected chat language.
   */
  language: Lang | undefined
}
export type ResolvedConfig = { config: Config; invalid: string[] }

/** `chat`: empty when unknown. `outputs`: one rule per channel, in the user's words. */
export type LanguageRules = { chat: string; outputs: string[] }

export type Handoff = {
  node: string
  objective: string
  next_step: string
  standing_orders: string[]
  decisions: string[]
  artifacts: string[]
  pending: string[]
  done: string[]
  drop: string[]
  lessons: string[]
  language: LanguageRules
}

/** P after `n` samples; `out`: the current run of outliers. */
export type Estimate = { p: number; n: number; out?: { dir: 1 | -1; samples: number[] } }
export type Profile = { byProject: Record<string, Estimate>; global?: Estimate }

export interface Session {
  id: string
  project: string
  /** A person can answer, and the session outlives its turn. */
  interactive: boolean
  subagent: boolean
  usage(): Promise<Usage | undefined>
  /** What P is made of before any sample: characters of the system prompt and tools, and the tokens a compaction keeps. */
  head?(): { chars: number; kept: number } | undefined
  /** What people typed, oldest first, as far back as the host still has it. Mail, reminders and plugin text removed. */
  userTexts(): Promise<{ first?: string; recent: string[] }>
  /** undefined when the host keeps it verbatim. */
  lastAnswer(): Promise<string | undefined>
  /** Private question on the cached prefix; undefined when there is no answer, whose cost is then unknown. */
  ask(question: string, signal: AbortSignal): Promise<{ text: string; usage?: AskUsage } | undefined>
  compact(req: CompactRequest): Promise<CompactResult>
  /**
   * Resolves once nothing waits in the host's queue. For a host that raises a prompt sent during a compaction only
   * after it (Claude Code): core submits then, unless a person came first.
   */
  whenFree?(): Promise<void>
  /** Starts a turn; rejects when it cannot. */
  submit(text: string): Promise<void>
  /** Absent where no yes/no dialog can be shown. */
  confirm?(text: string): Promise<boolean>
  status?(view: StatusView): void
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
  /** As the host names it; looked up when there is no price. */
  model?: string
  price?: { cacheRead: number; input: number }
  /** Messages in the request, where known: tells a new conversation from a resumed one. */
  messages?: number
}
export type AskUsage = { input: number; cacheRead: number; cacheWrite: number; output: number }
export type StatusView = { state: 'idle' | 'queued' | 'compacting'; text: string }

export type CompactRequest = {
  kind: 'quiet' | 'handoff'
  /** Set when `caps.instructions`. */
  instructions?: string
  /** Quiet compaction without `caps.instructions`: put it before the next turn, and take it back when the compaction fails. */
  note?: string
  handoffFile?: string
  /** Aborted when the session closes or the compaction takes too long. */
  signal: AbortSignal
}
export type CompactResult =
  /** `unconfirmed`: it ran, but the host gave no receipt. */
  | { ok: true; after?: number; unconfirmed?: boolean }
  /** `aborted`: a person stopped it. `retry`: another attempt may work. */
  | { ok: false; retry: boolean; aborted: boolean; reason: string }

/** One per session. Methods never throw: a failure is logged and the session goes on. */
export interface SessionControl {
  /**
   * Every start needs a `turnEnd`: until then a queued compaction waits. 'person' during a turn: they wrote into it.
   * A compaction the host runs between turns is reported as a turn of 'other' around `hostCompacted`.
   */
  turnStart(by: 'person' | 'plugin' | 'other'): void
  /** Size of a main request, not a subagent's or the summarizer's. */
  step(usage: Usage): void
  /** Any tool call of the main agent that finished. */
  toolResult(name: string): void
  /** Takes the lines owed to the model. Call it only where they can be delivered: a text result, the next step, a prompt nobody typed. */
  lines(): string[]
  /** Arms the quiet timer or runs the queue. `aborted`: a person stopped the turn. */
  turnEnd(end: { aborted: boolean }): void
  /** Context lines for a prompt a person typed, `lines` included. */
  personPrompt(text: string): string[]
  compactNow(args: unknown): Promise<{ ok: boolean; text: string }>
  /**
   * Any compaction that succeeded; core tells its own apart. An adapter that can miss the event calls this when it
   * sees the context shrink.
   */
  hostCompacted(event: { before?: number; after?: number; precompute?: boolean }): void
  /** For host-started compactions. */
  autoInstructions(): Promise<string | undefined>
  /** /compact-wise [now] */
  command(arg: string): Promise<string>
  close(): void
}
