# The lines and the price

When CompactWise asks, reminds or refuses depends on three lines above P, the size of the context right after a compaction. The [README](../../README.md#how-it-works) shows the defaults: P + 35k, P + 70k and P + 130k. This page has the details.

## Price

The quiet and reminder lines move with the price of a cache read, because that is what a large context costs you on every request. The cheaper the cache is next to fresh input, the longer it pays to wait:

| Cache read / input price | For example | Quiet | Reminder |
| --- | --- | --- | --- |
| 0.02 | DeepSeek V4.1 Flash | P + 105k | P + 195k |
| 0.025 | Claude Fable 5.2 | P + 99k | P + 184k |
| 0.05 | Claude Opus 5.6 and Sonnet 5.6, or a model it does not know | P + 70k | P + 130k |
| 0.1 | GPT-6 Luna | P + 49k | P + 92k |

The ratios come from the vendors' public price pages, read on 2026-12-23. The lines follow from a formula (`sqrt(0.05 / ratio)`, held between 0.5 and 1.5), so they are calculated, not tuned by experiment. A value you set in `quietGainK` or `steerGainK` is not scaled.

## Upper and lower bounds

Both lines stay below 80% of the size at which the host compacts by itself. They also stay below 80% of a size at which the model's price jumps, such as 100k for Claude Haiku 5.5. No line is lower than P + 25k.

On Haiku, whose ratio is also 0.1, that means 80k at most, or P + 25k once P is above 55k.

In a small window the host may therefore compact first. Its own compaction always stays on.

## What it saves

A request at 400k tokens of context reads four times as many tokens as one at 100k. That is arithmetic. How much of it reaches your bill depends on how long your sessions are and how warm the cache is, and there is no measured total for this version against no plugin.

The nearest data is a simulation for one of the earlier plugins. It replayed 14 days of our Claude Code transcripts (1,502 sessions, 38,549 requests) at Opus 5.6 prices. Moving from compaction with questions to quiet compaction halved the requests above 200k tokens, from 12% to about 6%, while the estimated cost stayed level ($2,457 and $2,460). Both sides of that comparison already had a compaction plugin, and the simulated one compacted without asking the model first, which CompactWise does.

The plugin has a cost of its own. The private question reads the context from the cache and writes a short answer. Its token use is in the log, so you can check what you pay: see the [FAQ](./FAQ.md#what-does-the-private-question-cost).
