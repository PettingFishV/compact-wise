# What has been tested

This page covers version 1.0.1. Its plugin code is the same as in 1.0.0.

The checks in real hosts ran on Windows 11 with Claude Code 2.1.357 (1.0.0 itself with 2.1.356), dsh 0.3.0-rc.4 and Pi 1.10.0. They have run on Windows only. The unit and contract tests also run on Linux and macOS.

Most of the checks in real hosts use a scripted model. The runs with real models are few and short, and most used a small model: Claude Haiku 5.5 on Claude Code, DeepSeek V4.1 Flash on dsh and Pi. The runs in the table used a release candidate or an earlier build, when the plugin was called evercontext. 1.0.0 then ran `compact_now` and the resumed work twice on each host (dsh over ACP), on two computers, in contexts of at most about 70k tokens.

## Runs with a real model

| What | Claude Code | dsh | Pi |
| --- | --- | --- | --- |
| Private question, then a quiet compaction | Two sessions in daily use, one of them at 151k tokens. Before that, the question once at 98k | Once, at 55k, with lowered thresholds | Once, at 47k, with lowered thresholds |
| `compact_now`, then the resumed work | Once at a terminal, once in a chat that Orca started, 6 times headless as in an Orca chat | 5 times over ACP, once in an Orca chat, once in the terminal app | 4 times in a scripted terminal, once by hand at 62k |

"Lowered thresholds" means a question 1 minute after the turn and a quiet line at P + 25k, with P set beforehand. In both runs the model agreed, and the next turn still had every fact it was asked for. Before rc.1, `compact_now` and the resumed work had also run once on each host.

The terminal and Orca chat runs and the sessions in daily use had rc.1. The code of rc.2 differs from it in one sentence, which tells the model not to repeat a next step that is already done. In the Orca chat on rc.1 the model did a step twice. In 14 runs on rc.2 it did the step once each time, but so did 6 runs on rc.1, so the effect of the sentence is not proven.

## Not verified

- 1.0.0 with a real model in a quiet compaction, on any host, and in dsh's terminal app.
- The private question with a real model on dsh and Pi at the default thresholds.
- `compact_now` with a real model in a context above about 90k tokens, on any host.
- At a terminal on Claude Code and in a chat that Orca started, anything beyond one short run with a small model.
- In dsh's terminal app, a community package, one press of Esc did not stop a running compaction.

How each host behaved when measured is in [DESIGN](./DESIGN.md#measured-host-behaviour).
