# pi-self-compact

**Pi Coding Agent 版 self-compact：插件决定什么时候问，模型决定要不要压。**

- **安静压缩**：上下文过了安静线、会话安静 3 分钟后，私下问模型一次现在是否合适。答 COMPACT 就压缩，压完不发任何 prompt；答 WAIT 就不压，上下文再涨 10K 才会再问。
- **长任务中途**：过了提醒线，在工具结果末尾加一行，请模型在下一个安全步骤调用 `compact_now`。压完自动按 `next_step` 接着做；压缩最终失败时上下文不变，任务同样继续（你取消压缩或已发新消息时除外）。

压缩由 Pi 自己的引擎执行（`ctx.compact`）。Pi 的阈值压缩和溢出压缩照常运行，本插件不拦截、不推迟、不改写。与 `claude-code-self-compact` 0.17.0 同一套设计。

## 安装

```sh
pi install <clone 目录>
```

配置写在 `~/.pi/agent/settings.json` 的 `selfCompact` 键，项目级 `.pi/settings.json` 的同名键覆盖它：

```json
{ "selfCompact": { "language": "zh" } }
```

装好或改完配置后 `/reload` 或重开 `pi`。

## 三条线

P 是一次压缩刚做完时的上下文大小。插件从压缩后的第一个请求里学到它（按项目和全局），学到之前用「系统提示词和工具 + `keepRecentTokens` + 5K 摘要」估算。

| 线 | 默认 | 作用 |
|---|---|---|
| 下限 | P + 35K | 低于它，`compact_now` 被拒绝；用户明确要求压缩时除外 |
| 安静线 | P + 70K | 高于它，安静后才问 |
| 提醒线 | P + 130K | 高于它，运行中的轮次里提醒；每再涨 5% 重复一次 |

安静线和提醒线最高为 Pi 自动压缩点（窗口 − `reserveTokens`）的 0.8 倍，最低为 P + 25K。

### 默认值怎么来的

每次请求都要按缓存读价重读整个上下文。多带 G 个 token，每次调用多花 r·G（r = 缓存读价 ÷ 输入价）；压缩一次的固定成本约为 F；每次调用增长 g。平均每次调用的成本 r·G/2 + F·g/G 在 **G = sqrt(2·F·g / r)** 时最低。

Opus 5.6：r = 0.05，F ≈ 68K 输入当量（写摘要、重建缓存、私下提问），g 按 1.5K 假设，得到 G ≈ 64K，默认取 70K。

Pi 能换模型，r 差别很大，所以 70K 和 130K 按当前模型的 `cost` 乘以 sqrt(0.05 / r)，限制在 0.5–1.5 倍：

| r | 模型例子 | 安静 / 提醒 |
|---|---|---|
| 0.02 | deepseek-flash | P + 105K / 195K |
| 0.05 | opus-5-6、gpt-6.2-sol | P + 70K / 130K |
| 0.10 | gpt-6-sol、gemini-pro | P + 50K / 92K |
| ≥ 0.20 | grok-4.7 | P + 35K / 65K |

没有价格的模型（本地、免费、没有缓存价）用 1 倍。自己设了 `quietGainK` / `steerGainK` 就按设的值，不再缩放。

小窗口（P = 30K，r = 0.05）：128K 窗口的自动压缩点是 111.6K，安静线和提醒线都落在 89K；64K 窗口的自动压缩点是 47.6K，低于 P + 25K，由 Pi 自己压。

## 私下提问

Pi 没有 fork 接口。插件用它公开的 `ctx.modelRegistry.streamSimple()` 重发上一轮的请求：同一个模型、系统提示词、工具、消息、思考档位和 session id，后面接上回答和问题，因此前缀命中缓存。

- 问答不进会话文件，不显示，也不进后续请求。会话里只记一条用量（`self-compact-judge`，只有数字），让费用统计完整。
- 判断标准只有一条：下一步如果只靠摘要加磁盘上的文件来做，会不会做得更差？等用户回复、后台任务在跑、剩余工作不多，都不是等待的理由；调试循环、做到一半的改动、只存在于对话里的数值或文本才是。
- 答 COMPACT 时模型可以附最多 2,500 字符的说明，交给 Pi 的摘要器。
- 没有明确结论或请求失败就不压。提问期间有新输入或新一轮开始，结论作废。压缩失败重试一次，不再重问。
- 费用估算（Opus 5.6，100K 上下文）：缓存读 $0.02 + 写入 $0.0075 + 输出 $0.006，约 $0.035，思考另计。实际的 `cacheRead` 和费用记在 `log.jsonl` 的 `judge:*` 行。

安静压缩之后，下一条用户消息带一行隐藏上下文：去哪里查原始历史，以及语言约定。

## 命令

- `/self-compact`：当前大小和各条线
- `/self-compact now`：立即压缩，不提问，压完不发 prompt

## 配置（全部可选）

| Key | 默认 | 含义 |
|---|---|---|
| `enabled` | `true` | `false`：不注册工具，什么都不做 |
| `language` | `en` | `zh` = 中文的提问、提醒、工具说明和续接 |
| `quietCompact` | `true` | 安静压缩开关 |
| `quietAfterMin` | `3` | 一轮结束后安静多少分钟才问 |
| `quietGainK` | 按价格 | 安静线 = P + 这么多 k tokens |
| `steerGainK` | 按价格 | 提醒线 = P + 这么多 k tokens |
| `strategy` | `summary` | 只影响 `compact_now`。`summary`：Pi 摘要器加交接单；`handoff`：交接单直接当摘要，不调摘要模型 |
| `status` | `true` | footer 状态条 |
| `recall` | `true` | 只读工具 `self_compact_recall`：按关键词、正则或 entry id 查会话原始历史 |
| `dataDir` | `''` | 状态目录，空 = `<agent 目录>/self-compact` |

未知的键会被忽略；值无效时用默认值，并在启动时提示。

## 交接单字段

| 字段 | 必填 | 含义 |
|---|---|---|
| `node` | ✓ | 节点，一句话 |
| `next_step` | ✓ | 压缩后第一步动作（写成给自己的指令） |
| `objective` | | 任务目标 |
| `standing_orders` | | 用户规则/授权/偏好，原话 |
| `decisions` | | 已定决定+理由 |
| `artifacts` | | 产物路径/URL/ID |
| `pending` | | 每个未完成项及回报方式 |
| `done` / `drop` / `lessons` | | 已完成 / 丢弃的支线 / 教训 |
| `language` | | `{chat, outputs[]}` 语言约定 |
| `user_requested` | | 用户最新消息明确要求压缩时填 `true`，不检查大小（扩展会核对那条消息） |

## 数据

都在 `~/.pi/agent/self-compact/`（或 `dataDir`）：

- `handoff/<时间>-<节点>.md`：交接单
- `log.jsonl`：每步一行，超过 2 MB 轮转为 `log.1.jsonl`。`armed`、`judge:compact|wait|failed|void`、`quiet`、`quiet:failed`、`steer`、`queued`、`denied:*`、`stale`、`aborted`、`preempted`、`retry`、`failed`、`resumed`、`handoff-summary`、`host-compact`、`done`、`continued`、`p-sample`、`error`
- `profile.json`：学到的 P

## 限制

- 子代理（`PI_SUBAGENT_CHILD=1`）里不加载；print/json 模式不提问、不提醒，`compact_now` 被拒
- 私下提问不经过其他扩展的 `before_provider_request` / `before_provider_headers`。有扩展改写请求体时，前缀可能不命中缓存，`judge:*` 行的 `cacheRead` 会显示出来
- Pi 压缩期间，TUI 会把输入排队；RPC 客户端发 prompt 会收到 Pi 的错误，需要压完重发
- Pi 的摘要器只看每个工具结果的前 2,000 个字符，所以提问里要求模型把更长结果中的准确数值写进说明
- 会话短到 Pi 切不出 `keepRecentTokens` 时，Pi 报 "Nothing to compact"，插件不重试；安静压缩等上下文再涨 10K 才会再问

## 从 0.1 升级到 0.3

行为：

- 删除轮末自检、节点信号与提醒、块首提示、`trigger.json`；由安静压缩和提醒线代替
- 删除硬封锁（`hardBlock`）：它替模型定了时机，还会卡住做到一半的工作
- 删除旧工具结果剪裁（`prune`）：它改写已缓存的前缀，之后的内容要按写价重付
- 删除 skill 工作集：Pi 的 skill 是磁盘上的文件，需要时可以再读
- `/self-compact now` 不再续接，也不再接受节点参数
- `enabled: false` 时不再注册工具

删除的配置键（留着也只会被忽略）：`floorCalls`、`nodeCalls`、`workCalls`、`floorPct`、`urgentK`、`summaryK`、`cacheReadRatio`、`outputRatio`、`nudgeStepPct`、`autoNodes`、`turnEndCheck`、`userRequested`、`hardBlock`、`prune`、`pruneKeepRecent`、`pruneMinChars`、`hotWindow`、`refInlineK`、`skillBudgetK`、`continuation`、`debounceMs`、`retryDelayMs`、`maxRetries`、`idlePollMs`、`maxIdlePolls`、`maxIdleWaitMs`、`rereadWindowMs`

删除的 `compact_now` 参数：`keep_skills`、`drop_skills`、`cold_next`

## 测试

```sh
npm test          # 离线单测（fake Pi host）
npm run test:e2e  # 真 Pi（RPC）+ 本地 mock 模型服务，临时 home 和数据目录
```

e2e 有四个场景，`E2E_ONLY=quiet,wait` 可单跑，`PI_CLI` 指定 Pi 的 `dist/cli.js`，`E2E_VERBOSE=1` / `E2E_KEEP=1` 看事件流、保留临时目录：

- `summary` / `handoff`：提醒行写进工具结果 → `compact_now` → 压缩 → 自动续接 → recall 查回旧内容；`handoff` 没有摘要请求
- `quiet`：提问请求的前缀、工具和参数与上一轮请求逐字段相同；压缩后没有新请求；问答不在会话文件、事件流和后续请求里；下一条用户消息带一行说明
- `wait`：不压缩；涨不到 10K 不再问

## 借鉴（Pi 生态扫盘）

2026-12 扫过一圈 Pi 的 compaction / handoff 类扩展，已吸收的点：

| 来源 | 它做了什么 | 我们吸收成什么 |
|---|---|---|
| [disler/self-compact-pi-agent](https://github.com/disler/self-compact-pi-agent) | 硬闸门：到 cutoff 后除 `self_compact` 外所有工具被 block，逼模型先写交接 | 0.3.0 起移除：硬封锁替模型定了时机，改为提醒线上的一行提示 |
| [jals1212/pi-compactor](https://github.com/jals1212/pi-compactor) | prune 旧 tool 输出；`handoff-only` 策略不调 LLM；footer `🗜️ N× · 620k to compact` 状态；`start fresh` 建议 | `strategy: "handoff"`；footer 状态条。`prune` 0.3.0 起移除（改写已缓存的前缀，后续内容要按写价重付） |
| [martintsan/pi-handoff-chain](https://github.com/martintsan/pi-handoff-chain) | `session_before_compact` 直接拿交接文档当摘要（“free compact”） | 同上 `strategy: "handoff"` |
| [DavidEasden/pi-compact](https://github.com/DavidEasden/pi-compact) | 压缩后按 entry ID / 关键词回查原始历史 | 只读工具 `self_compact_recall`（query / 正则 / entry_id） |
| [lennartschoch/pi-cache-compact](https://github.com/lennartschoch/pi-cache-compact)、[proper-compact](https://pi.dev/packages/proper-compact) | 指出 Pi 默认摘要把每个 tool result 截断到 2000 字符；摘要请求冷启动烧 cache | `handoff` 策略完全绕开摘要器；交接单原文放 continuation，不依赖摘要 |
| [pi-compact-assistant](https://pi.dev/packages/pi-compact-assistant) | 门槛前不给模型工具，门槛后才声明 `compact`；mid-conversation system 消息下指令 | 未采用：工具列表中途变化会让缓存前缀失效，所以工具常驻、说明里不含会变的数字 |
| [pi-smart-compact](https://github.com/alpertarhan/pi-smart-compact) | folio 状态机、决策 Stable ID、归档与 undo | 太重未做；仅借鉴了“旧输出归档可回查”的思路 → `recall` |
| [Chasen-Liao/pi-auto-compact](https://github.com/Chasen-Liao/pi-auto-compact)、[pi-midrun-compact](https://pi.dev/packages/pi-midrun-compact)、[@pify/compact](https://pi.dev/packages/@pify/compact) | 纯阈值自动压缩（中间不是模型决定时机） | 与本项目正交，不吸收 |

注意：npm 上已有一个同名的 `pi-self-compact@0.2.0`（2026-09，作者 someone else）。本包是本地目录包，不占 npm 名；将来要发布需改包名。

## License

MIT OR Apache-2.0（沿用 dsh-self-compact / claude-code-self-compact 的双许可）
