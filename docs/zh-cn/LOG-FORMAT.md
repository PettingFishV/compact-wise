# `log.jsonl`

`<数据目录>/log.jsonl` 每行一个 JSON 对象。超过 2 MB 后，文件改名为 `log.1.jsonl`，再开一个新的。

每行都有 `ts`（ISO 8601）、`host` 和 `result`。属于某个会话的行有 `session`；关于排队中的 `compact_now` 的行有 `node`。

| `result` | 何时写 | 字段 |
| --- | --- | --- |
| `loaded` | adapter 启动 | |
| `config-invalid` | 有设置无效，用了默认值 | `keys` |
| `steer` | 请模型调用 `compact_now` 的那行提醒已送出 | `tokens`、`pct` |
| `queued` | `compact_now` 被接受 | `tokens`、`pct`、`file`、`language`（`tool`、`config`、`detected`、`none`）、低于下限时的 `early` |
| `replaced` | 第二次调用取代了排队中的那次 | |
| `denied:<原因>` | `compact_now` 被拒：`inactive`、`busy`、`missing`、`no-usage`、`below-floor`、`declined`、`interrupted`、`write` | 视情况有 `missing`、`tokens`、`pct`、`floor`、`reason` |
| `retry` | 一次尝试失败，还会再试 | `reason`；要等一轮结束时有 `waits: "turn"` |
| `done` | 排队的压缩已执行 | `before`、`after`、`durationMs`、`unconfirmed` |
| `preempted` | 别的压缩先发生了 | |
| `failed` | 放弃了排队的压缩 | `reason`、`durationMs` |
| `aborted` | 用户停下了这一轮或这次压缩 | 停下的是压缩时有 `reason` |
| `stale` | 请求之后又有 3 次以上其他工具调用 | |
| `closed` | 会话关闭时还有请求在排队 | |
| `continued`、`resumed` | 压缩后续接了任务；压缩失败后续接了任务 | |
| `judge:compact`、`judge:wait`、`judge:unclear` | 私下提问得到了回答；`unclear` 表示没有结论 | `tokens`、`pct`、`cost`、`reason` |
| `judge:failed` | 没有得到回答 | `tokens`、`pct`、`cost`、`reason` |
| `judge:void` | 回答之前有了新动静 | `tokens`、`pct`、`cost` |
| `quiet`、`quiet:failed` | 没有交接单的压缩已执行或失败 | `trigger`（`quiet`、`command`）、`tokens`、`before`、`after`、`durationMs`、`unconfirmed`、`reason` |
| `host-compact` | 宿主或用户做了压缩 | `before`、`after`，单位 token，宿主不提供就没有 |
| `p-sample` | 学到一次压缩后的大小 | `tokens`、`p`（项目的新估计） |
| `error` | 某处失败，但没有别的东西依赖它 | `where`、`reason` |

`pct`、`before` 和 `after` 是宿主显示的百分比，`host-compact` 除外。`cost` 是宿主报告的 token 数（`input`、`cacheRead`、`cacheWrite`、`output`），或 `"unknown"`。
