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

## 1.0.1 at a terminal, in an Orca chat and in dsh's terminal app

These runs were on Windows 11 with the default thresholds, except where noted. Claude Code used Claude Haiku 5.5 in a 400k window, except where noted, dsh used DeepSeek V4.1 Flash.

| What | Runs | Result |
| --- | --- | --- |
| Claude Code at a terminal: `compact_now`, then the resumed work | 3, at 112k to 151k tokens | Resumed once, each step done once. In one run a typed but unsent text was still in the input box |
| The same, with a message sent during the compaction | 6, at 78k to 161k | The message was answered and no automatic continuation followed |
| The same, with one press of Esc during the compaction | 1 | The compaction stopped and nothing resumed |
| Claude Code: a message sent during a quiet compaction | 2, one with lowered thresholds | The message was answered |
| Claude Code in a chat that `orca agent launch` opened | 2, at 83k and 84k | Resumed once, each step done once |
| Claude Code in a chat opened with **Start chat** in the Orca window, on Claude Opus 5.6 | 1, at 84k | Resumed once, each step done once. An accessibility action pressed the button, not the mouse |
| dsh's terminal app: `compact_now`, then the resumed work | 2, at 79k | Resumed once, each step done once |
| dsh's terminal app: a message sent during the compaction | 2 | The message was answered and no automatic continuation followed |
| dsh's terminal app: Esc during the compaction | 2 with one press, 2 with two | The compaction went on and the work resumed. Two presses also open the app's rewind picker |

After a message during a compaction, the model decides whether to go on with the interrupted task. Sometimes it did, sometimes it answered and waited. If it waits, tell it to go on.

Esc does not stop the compaction in dsh's terminal app, a community package, because the app marks every compaction that it did not start itself as not cancellable.

## Not verified

- A quiet compaction with a real model on 1.0.0 or later, on dsh and Pi.
- The private question with a real model on dsh and Pi at the default thresholds.
- `compact_now` with a real model in a context above about 90k tokens on dsh and Pi, and above about 160k on Claude Code.
- At a terminal on Claude Code, any model other than a small one.

How each host behaved when measured is in [DESIGN](./DESIGN.md#measured-host-behaviour).
