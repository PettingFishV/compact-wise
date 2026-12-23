# `log.jsonl`

One JSON object per line in `<data directory>/log.jsonl`. Past 2 MB the file becomes `log.1.jsonl` and a new one starts.

Every row has `ts` (ISO 8601), `host` and `result`. Rows of a session have `session`; rows about a queued `compact_now` have `node`. Until the adapters use core, `loaded` is the only row they write.

| `result` | Written when | Fields |
| --- | --- | --- |
| `loaded` | the adapter started | |
| `config-invalid` | settings were invalid and defaults are used | `keys` |
| `steer` | the line that asks for `compact_now` was handed out | `tokens`, `pct` |
| `queued` | `compact_now` was accepted | `tokens`, `pct`, `file`, `language` (`tool`, `config`, `detected`, `none`), `early` below the floor |
| `replaced` | a second call replaced the queued one | |
| `denied:<why>` | `compact_now` was refused: `inactive`, `busy`, `missing`, `no-usage`, `below-floor`, `declined`, `interrupted`, `write` | `missing`, `tokens`, `pct`, `floor`, `reason` where they apply |
| `retry` | an attempt failed and another follows | `reason`, `waits: "turn"` when it waits for the end of a turn |
| `done` | the queued compaction ran | `before`, `after`, `durationMs`, `unconfirmed` |
| `preempted` | another compaction came first | |
| `failed` | the queued compaction was given up | `reason`, `durationMs` |
| `aborted` | a person stopped the turn or the compaction | `reason` |
| `stale` | more than 3 other tool calls followed the request | |
| `closed` | the session closed with a request queued | |
| `continued`, `resumed` | the work was resumed after a compaction, or after a failed one | |
| `judge:compact`, `judge:wait`, `judge:unclear` | the private question was answered; `unclear` names no verdict | `tokens`, `pct`, `cost`, `reason` |
| `judge:failed` | no answer | `tokens`, `pct`, `cost`, `reason` |
| `judge:void` | something happened before the answer | `tokens`, `pct`, `cost` |
| `quiet`, `quiet:failed` | a compaction without a handoff ran or failed | `trigger` (`quiet`, `command`), `tokens`, `before`, `after`, `durationMs`, `unconfirmed`, `reason` |
| `host-compact` | the host or a person compacted | `before`, `after` in tokens |
| `p-sample` | the size after a compaction was learned | `tokens`, `p` (the project's new estimate) |
| `error` | something failed that nothing depended on | `where`, `reason` |

`pct`, `before` and `after` are percentages as the host shows them, except in `host-compact`. `cost` holds the tokens the host reported (`input`, `cacheRead`, `cacheWrite`, `output`) or `"unknown"`.
