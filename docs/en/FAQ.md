# FAQ

## Timing

### When does it compact?

In two cases. After a turn has ended and 3 minutes have passed, the plugin asks the model in private if the context is above the quiet line. It compacts when the model answers yes. During a long turn the model itself calls `compact_now`, on its own from the floor up, or after the one-line reminder above the reminder line. The compaction runs when that turn ends. The sizes are in the [README](../../README.md#how-it-works), and `/compact-wise` shows them for your session.

### It never compacts. Is it broken?

Type `/compact-wise`. If the context is below the quiet line, nothing is due yet. If it is above, look at the last `judge:` rows in `log.jsonl`: a `judge:wait` row has the model's reason. After a "wait" the model is asked again once the context has grown by 10k tokens. Subagents and one-shot runs such as `claude -p` are left alone.

### What if it picks a bad moment?

A compaction cannot be undone, but the text from before it is still on disk, and the model is told where to search it. Ask for the missing detail by name, for example "search the transcript for the error from the migration". On Pi the `compact_wise_recall` tool does that search. After a `compact_now` there is also the handoff file.

If it happens often, raise `quietGainK` and `steerGainK`, or set `quietCompact` to `false` to keep only the compactions the model asks for with a handoff. A bug report with the `judge:compact` row, whose `reason` says why the model agreed, helps to improve the question.

### Can it start while I am typing?

Yes. The plugin cannot see you typing. Your message is answered after the compaction. Pi's RPC mode refuses a message during a compaction, and the client has to send it again. A message that arrives while the private question is still open cancels the question.

### Can I compact right now?

Type `/compact-wise now`, or tell the model to compact. The command compacts without a handoff. When you tell the model, it writes one and goes on with the next step afterwards.

## Turning it off

### How do I turn it off?

Set `enabled` to `false` and restart the host. Then there is no tool, no private question and no reminder. To stop only the private question, set `quietCompact` to `false`. On Claude Code, `DISABLE_COMPACT=1` in the environment also turns the plugin off. The commands for each host are under [Settings](../../README.md#settings), and how to remove it is under [Uninstall](../../README.md#uninstall).

## Cost and data

### What does the private question cost?

One request that reads the current context, from the cache when the cache is still warm, and writes a short answer. When the cache has expired, the provider bills those tokens at a higher rate. After a "wait" the next question comes only after 10k tokens of growth.

The log has the token use of each question, as the host reported it. With [jq](https://jqlang.org):

```sh
jq -c 'select(.result | startswith("judge")) | {result, tokens, cost, reason}' ~/.claude/compact-wise/log.jsonl
```

A question that was interrupted has the cost `"unknown"`, because the host reports nothing useful for it.

### How much will I save?

That has not been measured for this version. What is known, and a simulation for an earlier plugin, is in [LINES](./LINES.md#what-it-saves).

### What does it send, and where?

The plugin makes no network calls of its own and sends no telemetry. The private question and the summary are requests that the host makes to the model your session already uses. Logs and handoffs stay on your disk.

### Where is the handoff?

In `handoff/` in the data directory. The message the model gets after the compaction names the file. The data directory is:

- Claude Code: `~/.claude/compact-wise`, also when `CLAUDE_CONFIG_DIR` is set
- dsh: `$DSH_HOME/compact-wise`, by default `~/.dsh/compact-wise`
- Pi: `<agent directory>/compact-wise`, by default `~/.pi/agent/compact-wise`

Only `compact_now` writes a handoff. A quiet compaction has none. There the model's notes from its answer go to the summarizer, or on dsh back to the model after the compaction. Handoffs hold your messages word for word and are not deleted for you, so look before you share one.

## Compared with the host

### How does it differ from the host's own compaction?

The host compacts when the window is nearly full, wherever the work happens to be. CompactWise acts earlier, asks the model whether the moment is right, and in a long task has the model write a handoff first. The summary itself is still made by the host. Pi with `strategy` set to `handoff` is the exception: after `compact_now` the handoff is the summary.

### Does the host's compaction still work?

Yes, it stays on. In a small window it may come first. On Claude Code, the plugin then adds its own instructions for the summary, unless you gave some with `/compact`.

### Are the lines the same for every model?

No. They move with the price of a cache read and stay below a price jump. [LINES](./LINES.md) has the table. If a gateway hides the price and the plugin does not know the model's name, set `quietGainK` and `steerGainK` yourself.

## Moving from the earlier plugins

### I use evercontext, claude-code-self-compact, dsh-self-compact or pi-self-compact. What do I do?

Remove the old plugin first. With both installed the model sees two `compact_now` tools, and two timers run. Old names and settings keys are not read, so set your settings again under the new names. The steps for each host, and the way back, are in [MIGRATION](./MIGRATION.md).

### Do I lose what the old plugin learned?

Not if you copy `profile.json`, whose format is the same. Without it each project learns again, and trusts its own estimate after three compactions.
