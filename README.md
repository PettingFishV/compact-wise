# Evercontext

Context that is effectively unlimited, compacted at the best moment, for far fewer tokens. One plugin for [Claude Code](https://claude.com/claude-code), DeepSeek Harness (dsh) and [Pi](https://pi.dev).

English | [简体中文](./README.zh-cn.md)

A coding agent sends its whole context again with every request. The longer a session runs, the more each step costs, until the host compacts at whatever moment the window happens to fill up, often halfway through an edit.

Evercontext compacts earlier, and lets the model pick the moment:

- When a session goes quiet with a large context, it asks the model in private whether this is a good point. If the model says yes, it compacts. You see no question and no extra turn.
- In a long task, the model calls `compact_now` with a handoff it wrote itself: your rules in your words, decisions, open items, the next step. After the compaction the work goes on by itself.

So a session can run for as long as the task does. A compaction is still a summary and can lose detail. That is why the timing is left to the model, the handoff is kept as a file, and the model is told where to search the text from before.

> Status: 1.0.0-rc.1, a release candidate. What has been tested, and what has not, is under [Limits](#limits). It replaces claude-code-self-compact, dsh-self-compact and pi-self-compact. Remove those first, because they offer the same tool: [MIGRATION](./docs/en/MIGRATION.md).

## How it decides

Everything is measured from P, the size of your context right after a compaction. P is learned per project.

| Line | Default | What happens there |
| --- | --- | --- |
| Floor | P + 35k tokens | Below it `compact_now` is refused, unless you asked for the compaction |
| Quiet | P + 70k | 3 minutes after a turn, the model is asked in private. After a "wait" it is asked again once the context has grown by 10k |
| Reminder | P + 130k | During a turn, one line asks the model to call `compact_now` at the next safe step |

With P = 80k and a model at the usual price, that is 115k, 150k and 210k.

The quiet and reminder lines move with the price of a cache read, because that is what a large context costs you on every request. The cheaper the cache is next to fresh input, the longer it pays to wait:

| Cache read / input price | For example | Quiet | Reminder |
| --- | --- | --- | --- |
| 0.02 | DeepSeek V4.1 Flash | P + 105k | P + 195k |
| 0.025 | Claude Fable 5.2 | P + 99k | P + 184k |
| 0.05 | Claude Opus 5.6 and Sonnet 5.6, or a model it does not know | P + 70k | P + 130k |
| 0.1 | GPT-6 Luna | P + 49k | P + 92k |

The ratios come from the vendors' public price pages, read on 2026-12-23. The lines follow from a formula (`sqrt(0.05 / ratio)`, held between 0.5 and 1.5), so they are calculated, not tuned by experiment.

Both lines also stay below 80% of the size at which the host compacts by itself, and below 80% of a size at which the model's price jumps, such as 100k for Claude Haiku 5.5. No line is lower than P + 25k. On Haiku, whose ratio is also 0.1, that means 80k at most, or P + 25k once P is above 55k. In a small window the host may therefore compact first. Its own compaction always stays on.

### What it saves

A request at 400k tokens of context reads four times as many tokens as one at 100k. That is arithmetic. How much of it reaches your bill depends on how long your sessions are and how warm the cache is, and there is no measured total for this version against no plugin.

The nearest data is a simulation for one of the earlier plugins. It replayed 14 days of our Claude Code transcripts (1,502 sessions, 38,549 requests) at Opus 5.6 prices. Moving from compaction with questions to quiet compaction halved the requests above 200k tokens, from 12% to about 6%, while the estimated cost stayed level ($2,457 and $2,460). Both sides of that comparison already had a compaction plugin, and the simulated one compacted without asking the model first, which Evercontext does.

The plugin has a cost of its own. The private question reads the context from the cache and writes a short answer. Its token use is in the log, so you can check what you pay.

## Install

There is no build step and there are no runtime dependencies.

### Claude Code

```sh
claude plugin marketplace add w21180239/evercontext
claude plugin install evercontext@evercontext
```

Restart Claude Code.

### dsh

```sh
dsh plugin --profile <name> add github:w21180239/evercontext
```

Restart dsh. Needs dsh 0.3.0-alpha.1 or later, below 0.4.

### Pi

```sh
pi install git:github.com/w21180239/evercontext
```

Restart Pi, or type `/reload`.

### Check it

Type `/evercontext` in a session. It shows the context size and the lines. dsh has no slash commands over ACP, which is how Orca runs it. There, ask the model whether it has a `compact_now` tool.

### A fixed version

The commands above follow the main branch. To stay on one release, add its tag:

| Host | Source with a tag |
| --- | --- |
| Claude Code | `w21180239/evercontext@<tag>` in `marketplace add` |
| dsh | `github:w21180239/evercontext#<tag>` |
| Pi | `git:github.com/w21180239/evercontext@<tag>` |

## Settings

All are optional. An invalid value keeps its default and is reported, on dsh in the log only.

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | `false`: no tool, no private question, no reminder |
| `language` | not set | `en` or `zh`: the language of the plugin's own texts and of the chat. Not set: English texts, and the chat language is detected |
| `quietCompact` | `true` | `false`: no private question. `compact_now` and the reminder stay |
| `quietAfterMin` | `3` | Minutes after a turn before the question |
| `quietGainK` | by price | Quiet line, in thousand tokens above P |
| `steerGainK` | by price | Reminder line, in thousand tokens above P |
| `releaseStopHooks` | `false` | Claude Code only. A queued compaction ends a turn that a Stop hook such as `/goal` holds open. Works only where plugins may hook Stop |
| `dataDir` | see [Files](#files) | dsh and Pi only |
| `strategy` | `summary` | Pi only. `handoff`: after `compact_now` the handoff itself is the summary, and no summary request is made |
| `recall` | `true` | Pi only. The `evercontext_recall` tool, which searches the session's full history |
| `status` | `true` | Pi only. The footer |

Claude Code, from a shell. All values are strings here:

```sh
echo '{"language": "en", "quietAfterMin": "5"}' | claude plugin configure evercontext@evercontext --values-stdin
```

dsh, in the profile's `cordis.patch.yml`:

```yaml
- id: evercontext
  config:
    quietAfterMin: 5
```

Pi, in `~/.pi/agent/settings.json`:

```json
{ "evercontext": { "quietAfterMin": 5 } }
```

Restart the host after a change. On Claude Code, `DISABLE_COMPACT=1` in the environment also turns the plugin off.

## Commands

| Command | What it does |
| --- | --- |
| `/evercontext` | Shows the context size and the lines |
| `/evercontext now` | Compacts at once, without asking the model |

You can also just ask the model to compact. Below the floor, a dialog asks you to confirm where the host can show one.

## Files

| Host | Directory |
| --- | --- |
| Claude Code | `~/.claude/evercontext` |
| dsh | `$DSH_HOME/evercontext`, by default `~/.dsh/evercontext` |
| Pi | `<agent directory>/evercontext`, by default `~/.pi/agent/evercontext` |

- `log.jsonl` has one JSON object per event: each verdict with its reason and token use, each compaction with the size before and after, each failure. Past 2 MB it moves to `log.1.jsonl`. All rows are described in [LOG-FORMAT](./docs/en/LOG-FORMAT.md).
- `handoff/` has the handoffs. They hold your first message and your latest ones, word for word.
- `profile.json` has the learned sizes, by project path.
- On Claude Code, `<session id>/intent.md` has the first message of a session.

The plugin makes no network calls of its own and sends no telemetry. The private question and the summary go through the host to the model your session already uses. Handoffs are not deleted for you.

To see what it decided and why, with [jq](https://jqlang.org):

```sh
jq -c 'select(.result | test("^(judge|quiet|queued|done)"))' ~/.claude/evercontext/log.jsonl
```

## Limits

- It works in the main session only: at a terminal, in Orca chats, in dsh's web app and ACP clients, and in Pi's RPC mode. Subagents and one-shot runs (`claude -p`, `dsh headless`, dsh SDK runs, Pi's print and JSON modes) are left alone.
- The plugin cannot see you typing, so a quiet compaction can start while you write. Your message is answered after it. Pi's RPC mode refuses a message during a compaction, and the client has to send it again.
- dsh's summarizer takes no instructions. There the handoff and the model's notes are handed back after the compaction, and do not shape the summary.
- dsh has no footer and no dialog. The `user_requested` flag that the model sets is trusted and logged.
- Some gateways and virtual models report no price and have a name the plugin does not know. They get the lines for 0.05. Set `quietGainK` and `steerGainK` if that is wrong for you.

Tested on Windows 11 with Claude Code 2.1.357, dsh 0.3.0-rc.4 and Pi 1.10.0. The unit and contract tests also run on Linux and macOS. The checks in real hosts have run on Windows only.

Most of those checks use a scripted model. With real models there have been only a few short runs: `compact_now` and the resumed work once on each host, and the private question once, on Claude Code at 98k tokens.

Not verified:

- The private question with a real model on dsh and Pi, and `compact_now` with a real model in a large context on any host.
- On Claude Code, a session with a real model at a terminal, and a session that Orca itself started. Both were tested with the scripted model, the second with Orca's environment variables set.
- In dsh's terminal app, a community package, one press of Esc did not stop a running compaction.

## Uninstall

```sh
claude plugin uninstall evercontext@evercontext
claude plugin marketplace remove evercontext
```

```sh
dsh plugin --profile <name> remove evercontext
```

```sh
pi remove git:github.com/w21180239/evercontext
```

On dsh, also remove the `evercontext` row from `cordis.patch.yml` if you added one. The data directory stays until you delete it.

## Develop

```sh
npm ci
npm run check        # types, versions, core purity, ASCII
npm test             # core, dsh and Pi; Node 24 or later
npm run test:claude  # Claude Code; needs the claude CLI
```

How it is built, and how each host behaved when measured: [DESIGN](./docs/en/DESIGN.md). Changes: [CHANGELOG](./CHANGELOG.md).

## License

[MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
