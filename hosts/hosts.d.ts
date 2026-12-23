// The parts of the host APIs the adapters use. The hosts are not dev dependencies: each is a full
// application, and Claude Code publishes its types only inside the CLI.

declare module 'claude-code' {
  export interface Dollar {
    clock: { now(): Promise<number> }
    env: { get(name: string): Promise<string | undefined> }
    fs: {
      exists(path: string): Promise<boolean>
      stat(path: string): Promise<{ version?: number }>
      read(path: string): Promise<string>
      write(path: string, data: string, options: { ifVersion: number }): Promise<{ isSet: boolean }>
    }
  }
  type Hook = ($: Dollar, e: object, next: (e: object) => Promise<unknown>) => Promise<unknown>
  export type Register = (on: (event: string, hook: Hook) => void, options: Record<string, unknown>) => void
}

declare module '@earendil-works/pi-coding-agent' {
  export interface ExtensionAPI {
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void
  }
  export function getAgentDir(): string
}
