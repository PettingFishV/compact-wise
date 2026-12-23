# Evercontext

One compaction plugin for three coding agents: [Claude Code](https://claude.com/claude-code), DeepSeek Harness (dsh) and [Pi](https://pi.dev).

English | [简体中文](./README.zh-cn.md)

Long sessions get expensive and forgetful. Evercontext compacts them at quiet moments the model approves, and gives the model a `compact_now` tool with a self-written handoff for the middle of a long task, so work resumes by itself.

> **Status: 0.1.0, skeleton.** The package installs and loads on all three hosts and writes one line to its log. It does not compact yet. Until it does, use [claude-code-self-compact](https://github.com/w21180239/claude-code-self-compact), [dsh-self-compact](https://github.com/w21180239/dsh-self-compact) or [pi-self-compact](https://github.com/w21180239/pi-self-compact).

## Install

| Host | Command |
| --- | --- |
| Claude Code | `claude plugin marketplace add w21180239/evercontext`, then `claude plugin install evercontext@evercontext` |
| dsh | `dsh plugin --profile <name> add github:w21180239/evercontext`, then restart dsh |
| Pi | `pi install git:github.com/w21180239/evercontext` |

Each host loads the same repository root. There is no build step and there are no runtime dependencies.

## Log

One JSON object per line: `ts`, `host`, `result`.

| Host | File |
| --- | --- |
| Claude Code | `~/.claude/evercontext/log.jsonl` |
| dsh | `$DSH_HOME/evercontext/log.jsonl` (default `~/.dsh`), or `dataDir` in the row's config |
| Pi | `<agent dir>/evercontext/log.jsonl` (default `~/.pi/agent`) |

## Develop

```sh
npm ci
npm run check        # types, versions, core purity, ASCII
npm test             # core, dsh and Pi
npm run test:claude  # Claude Code, needs the claude CLI
```

Architecture and measured host behaviour: [docs/en/DESIGN.md](./docs/en/DESIGN.md).

## License

[MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
