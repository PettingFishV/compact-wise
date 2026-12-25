<div align="center">

<img src="./repo-assets/logo.svg" width="96" alt="CompactWise logo">

# CompactWise

**Compacts by itself at the right moment, and saves tokens. A plugin for Claude Code, DeepSeek Harness and Pi: the model picks the moment, so a session can run for as long as the task does.**

[Quick start](#quick-start) · [What you see](#what-you-see) · [Settings](#settings) · [Privacy](#privacy) · [Limits](#limits) · [Docs](./docs/README.md) · English | [简体中文](./README.zh-cn.md)

[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg?style=flat)](#license)
[![CI](https://img.shields.io/github/actions/workflow/status/PettingFishV/compact-wise/ci.yml?branch=main&style=flat&label=CI)](https://github.com/PettingFishV/compact-wise/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/PettingFishV/compact-wise?include_prereleases&style=flat)](https://github.com/PettingFishV/compact-wise/releases)
[![Stars](https://img.shields.io/github/stars/PettingFishV/compact-wise.svg?style=flat)](https://github.com/PettingFishV/compact-wise/stargazers)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-tested%20on%202.1.357-D97757.svg?style=flat)](#requirements)
[![DeepSeek Harness](https://img.shields.io/badge/dsh-0.3-4D6BFE.svg?style=flat)](#requirements)
[![Pi](https://img.shields.io/badge/Pi-tested%20on%201.10.0-0E645C.svg?style=flat)](#requirements)

</div>

With CompactWise the context is effectively unlimited: it is compacted again and again, at points the model chooses. Each compaction is still a summary and can lose detail. That is why the model judges the timing, the handoff it writes in the middle of a task is kept as a file, and the model is told where to search the text from before.

> Status: 1.0.1. What has been tested, and what has not, is under [Limits](#limits). It was called evercontext before 1.0.0, and it replaces claude-code-self-compact, dsh-self-compact and pi-self-compact. Remove those first, because they offer the same tool: [MIGRATION](./docs/en/MIGRATION.md).

## Why

A coding agent sends its whole context again with every request. The longer a session runs, the more each step costs. In the end the host compacts, at whatever moment the window happens to fill up, often halfway through an edit.

A request at 400k tokens of context reads four times as many tokens as one at 100k. CompactWise compacts earlier, when the model says that little would be lost. How much of that reaches your bill depends on how long your sessions are and how warm the cache is. There is no measured total for this version against no plugin. The nearest data, a simulation for an earlier plugin, is in [LINES](./docs/en/LINES.md#what-it-saves).

## How it works

<p align="center"><img src="./repo-assets/flow.svg" alt="How CompactWise decides, by context size. Above the quiet line, a private question asks the model whether this is a good point; if it agrees, the context is compacted and the session waits. Above the reminder line, one line asks the model to call compact_now; it writes a handoff, the context is compacted and the work goes on. From the floor up the model may also call compact_now unasked. After each compaction the context is back near P." width="100%"></p>

1. When a session goes quiet with a large context, the plugin asks the model in private whether this is a good point. If the model says yes, it compacts. You see no question and no extra turn.
2. In a long task, the model calls `compact_now` with a handoff it wrote itself: your rules in your words, decisions, open items, the next step. After the compaction the work goes on by itself.

The lines are measured from P, the size of your context right after a compaction. P is learned per project.

| Line | Default | What happens there |
| --- | --- | --- |
| Floor | P + 35k tokens | Below it `compact_now` is refused, unless you asked for the compaction |
| Quiet | P + 70k | 3 minutes after a turn, the model is asked in private. After a "wait" it is asked again once the context has grown by 10k |
| Reminder | P + 130k | During a turn, one line asks the model to call `compact_now` at the next safe step |

With P = 80k and a model at the usual price, that is 115k, 150k and 210k. The quiet and reminder lines move with the model's cache price and stay below the size at which the host compacts by itself. In a small window the host may still compact first. Its own compaction always stays on. The price table and the formula are in [LINES](./docs/en/LINES.md), the internals in [DESIGN](./docs/en/DESIGN.md).

## Requirements

| Host | Version |
| --- | --- |
| [Claude Code](https://claude.com/claude-code) | Tested on 2.1.357 |
| DeepSeek Harness (dsh) | 0.3.0-alpha.1 or later, below 0.4. Tested on 0.3.0-rc.4. Its plugin commands need [pnpm](https://pnpm.io) on `PATH` |
| [Pi](https://pi.dev) | Tested on 1.10.0 |

There is no build step and there are no runtime dependencies.

## Quick start

### Claude Code

```sh
claude plugin marketplace add PettingFishV/compact-wise
claude plugin install compact-wise@compact-wise
```

Restart Claude Code.

### dsh

```sh
dsh plugin --profile <name> add github:PettingFishV/compact-wise
```

Restart dsh.

### Pi

```sh
pi install git:github.com/PettingFishV/compact-wise
```

Restart Pi, or type `/reload`.

### Check it

Type `/compact-wise` in a session. It shows the context size and the lines. dsh has no slash commands over ACP, which is how Orca runs it. There, ask the model whether it has a `compact_now` tool.

### A fixed version

The commands above follow the main branch. To stay on one release, add its tag:

| Host | Source with a tag |
| --- | --- |
| Claude Code | `PettingFishV/compact-wise@<tag>` in `marketplace add` |
| dsh | `github:PettingFishV/compact-wise#<tag>` |
| Pi | `git:github.com/PettingFishV/compact-wise@<tag>` |

### From a local clone

For a machine whose hosts cannot reach GitHub, or to work on the code. `<path>` is the absolute path of the clone:

```sh
git clone https://github.com/PettingFishV/compact-wise.git
```

| Host | Commands |
| --- | --- |
| Claude Code | `claude plugin marketplace add <path>`, then `claude plugin install compact-wise@compact-wise` |
| dsh | `dsh plugin --profile <name> add link:<path>`. pnpm warns about peer dependencies; the plugin loads anyway |
| Pi | `pi install <path>`. Pi may store it as a relative path. To uninstall, run `pi remove <path>` |

All three load the plugin from the clone itself, so keep it where it is. After a `git pull`, restart the host.

## What you see

Most of the time, nothing. After a compaction, Claude Code and Pi show a short notice such as `compacted 50% -> 8%`. Claude Code shows a status while a compaction is queued or running, and Pi's footer also shows how far the quiet line is. dsh has no footer, so there the notices go to its log.

| Command | What it does |
| --- | --- |
| `/compact-wise` | Shows the context size and the lines |
| `/compact-wise now` | Compacts at once, without asking the model |

With P = 80k in a window of 1M tokens, `/compact-wise` prints something like this:

```text
132k / 1000k (13%)
floor 115k, quiet 150k, steer 210k, after a compaction 80k, host compacts at 967k
```

`steer` is the reminder line. You can also just ask the model to compact. Below the floor, a dialog asks you to confirm where the host can show one.

## Settings

All are optional. An invalid value keeps its default and is reported, on dsh in the log only. On Claude Code a value of the wrong type, such as `"5"` for a number in a settings file, keeps the whole plugin from loading; the `configure` command below converts it for you. Restart the host after a change.

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false`: no tool, no private question, no reminder |
| `language` | not set | `en` or `zh`: the language of the plugin's own texts and of the chat. Not set: English texts, and the chat language is detected |
| `quietCompact` | `true` | `false`: no private question. `compact_now` and the reminder stay |
| `quietAfterMin` | `3` | Minutes after a turn before the question |
| `quietGainK` | by price | Quiet line, in thousand tokens above P |
| `steerGainK` | by price | Reminder line, in thousand tokens above P |
| `releaseStopHooks` | `false` | Claude Code only. A queued compaction ends a turn that a Stop hook such as `/goal` holds open. Works only where plugins may hook Stop |
| `dataDir` | see [Privacy](#privacy) | dsh and Pi only |
| `strategy` | `summary` | Pi only. `handoff`: after `compact_now` the handoff itself is the summary, and no summary request is made |
| `recall` | `true` | Pi only. The `compact_wise_recall` tool, which searches the session's full history |
| `status` | `true` | Pi only. The footer |

Claude Code, from a shell. All values are strings here:

```sh
echo '{"language": "en", "quietAfterMin": "5"}' | claude plugin configure compact-wise@compact-wise --values-stdin
```

dsh, in the profile's `cordis.patch.yml`:

```yaml
- id: compact-wise
  config:
    quietAfterMin: 5
```

Pi, in `~/.pi/agent/settings.json`:

```json
{ "compact-wise": { "quietAfterMin": 5 } }
```

On Claude Code, `DISABLE_COMPACT=1` in the environment also turns the plugin off.

## Privacy

The plugin makes no network calls of its own and sends no telemetry. The private question and the summary go through the host to the model your session already uses.

What it keeps stays on your disk:

| Host | Directory |
| --- | --- |
| Claude Code | `~/.claude/compact-wise` |
| dsh | `$DSH_HOME/compact-wise`, by default `~/.dsh/compact-wise` |
| Pi | `<agent directory>/compact-wise`, by default `~/.pi/agent/compact-wise` |

On Claude Code the directory does not follow `CLAUDE_CONFIG_DIR`: all configuration directories of one user share `~/.claude/compact-wise`, with its log and learned sizes.

- `log.jsonl` has one JSON object per event: each verdict with its reason and token use, each compaction with the size before and after, each failure. Past 2 MB it moves to `log.1.jsonl`. All rows are described in [LOG-FORMAT](./docs/en/LOG-FORMAT.md).
- `handoff/` has the handoffs. They hold your first message and your latest ones, word for word. They are not deleted for you.
- `profile.json` has the learned sizes, by project path.
- On Claude Code, `<session id>/intent.md` has the first message of a session.

To see what it decided and why, with [jq](https://jqlang.org):

```sh
jq -c 'select(.result | test("^(judge|quiet|queued|done)"))' ~/.claude/compact-wise/log.jsonl
```

## Limits

- It works in the main session only: at a terminal, in Orca chats, in dsh's web app and ACP clients, and in Pi's RPC mode. Subagents and one-shot runs (`claude -p`, `dsh headless`, dsh SDK runs, Pi's print and JSON modes) are never compacted by it. dsh still lists `compact_now` there, and it declines.
- The plugin cannot see you typing, so a quiet compaction can start while you write. Your message is answered after it. Pi's RPC mode refuses a message during a compaction, and the client has to send it again.
- dsh's summarizer takes no instructions. There the handoff and the model's notes are handed back after the compaction, and do not shape the summary.
- dsh has no footer and no dialog. The `user_requested` flag that the model sets is trusted and logged.
- Some gateways and virtual models report no price and have a name the plugin does not know. They get the default lines. Set `quietGainK` and `steerGainK` if that is wrong for you.
- The checks in real hosts have run on Windows 11 only, most of them with a scripted model. With real models there have been only short runs on each host, most with a small model. Esc does not stop a compaction in dsh's terminal app. On dsh and Pi the private question ran once each, with lowered thresholds; the default ones are not verified with a real model there. The full list is in [TESTING](./docs/en/TESTING.md).

## FAQ

When it compacts, what to do after a bad moment, what the question costs, how it differs from the host's own compaction: [FAQ](./docs/en/FAQ.md).

## Uninstall

```sh
claude plugin uninstall compact-wise@compact-wise
claude plugin marketplace remove compact-wise
```

```sh
dsh plugin --profile <name> remove compact-wise
```

```sh
pi remove git:github.com/PettingFishV/compact-wise
```

On dsh, also remove the `compact-wise` row from `cordis.patch.yml` if you added one. The data directory stays until you delete it.

## Contributing

Bug reports with the `/compact-wise` output help most. To work on the code:

```sh
npm ci
npm run check        # types, versions, core purity, ASCII
npm test             # core, dsh and Pi; Node 24 or later
npm run test:claude  # Claude Code; needs the claude CLI
```

The rules for a pull request are in [CONTRIBUTING](./CONTRIBUTING.md), changes in the [CHANGELOG](./CHANGELOG.md). Report a vulnerability in private, as [SECURITY](./SECURITY.md) says.

## License

[MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
