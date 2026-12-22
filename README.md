# pi-self-compact

**Pi Coding Agent 版的自研 self-compact：模型在任务节点自己决定压缩、写结构化交接单，Pi 自己的压缩引擎在轮末执行，然后自动按 next-step 续做。**

与 `claude-code-self-compact`、`dsh-self-compact` 同一套设计移植到 Pi：不替换 Pi 的压缩引擎，只决定*何时*调用它（`ctx.compact({ customInstructions })`）；阈值自动压缩仍是兜底。

## 工作原理

```
触发：模型自己的判断 / 节点信号 / 轮末自检 / 块首提示 / 门槛提醒
        │
预处理：超过节点档时先把旧的大 tool 输出在请求层剪成 stub（可选），到紧急档封锁除 compact_now 外的工具
        │
模型调用 compact_now(handoff)
        │
        ├─ 门槛（回本公式，按学到的 P）不满足 → 拒绝并报当前大小与门槛
        │
        ├─ 交接单写入 <dataDir>/handoff/<时间>-<节点>.md
        ├─ 排队，工具返回 "scheduled"，本轮结束
        │      （之后又超过 3 次工具调用 → 作废丢弃）
agent 落定（agent_settled）且空闲
        │
        ├─ ctx.compact({ customInstructions: 交接单 })   ← Pi 原生压缩 + 摘要器
        │     （strategy=handoff 时改为 session_before_compact 直接返回交接单为摘要，不调 LLM）
        ├─ estimatedTokensAfter → 学习 P（profile.json，按项目与全局）
        └─ sendMessage(continuation, triggerTurn)   ← 自动续接
               language 规则 · next · standing_orders · pending · decisions · artifacts 原文
               + skill 工作集（在用 skill 及其引用文件）
               + 交接单路径（需要细节用 self_compact_recall 查原始历史）
```

每个步骤都记一行到 `<dataDir>/log.jsonl`（超过 2 MB 轮转为 `log.1.jsonl`）。

## 安装

```sh
pi install <clone 目录>
```

局部开发版（本机在用）：

- settings.json 的 `packages` 里写本地路径，Pi 直接从该目录加载
- 配置写在 `~/.pi/agent/settings.json` 的 `selfCompact` 键（项目级 `.pi/settings.json` 同名键覆盖）：

```json
{
  "selfCompact": {
    "language": "zh"
  }
}
```

装好或改完配置后，在当前 Pi 会话里 `/reload` 或重开 `pi` 生效；`compact_now` 会出现在工具列表里。


## 命令

- `/self-compact`：显示当前状态（上下文占比、门槛 floor/node/urgent/P、是否排队中）
- `/self-compact now [node]`：不依赖模型选工具，直接排队一次压缩（node 缺省 "manual compact"），空闲后执行并自动续接

## 配置（全部可选）

| Key | 默认 | 含义 |
|---|---|---|
| `enabled` | `true` | `false`：工具仍在，但每个调用都被拒 |
| `language` | `en` | `zh` = 中文工具说明、拒绝理由、提醒与续接 |
| `floorCalls` | `20` | 回本门槛：在这次数调用内回本的上下文大小以下拒绝 |
| `nodeCalls` | `10` | 干净节点门槛 |
| `workCalls` | `8` | 一整块工作后的轮末自检门槛 |
| `floorPct` | `0` | 额外门槛（窗口占比，0 = 关） |
| `urgentK` | `350` | 紧急档（k tokens，上限为窗口的 80%） |
| `summaryK` | `10` | 预估摘要长度（k 输出 tokens） |
| `cacheReadRatio` | `0.1` | 缓存命中/未命中价格比 |
| `outputRatio` | `1.5` | 输出价格比 |
| `nudgeStepPct` | `0.05` | 提醒间隔（窗口占比） |
| `autoNodes` | `true` | 节点信号 + 轮末自检 + 块首提示 |
| `turnEndCheck` | `true` | 轮末自检单独开关 |
| `userRequested` | `true` | 用户最新消息明确要求压缩时，`user_requested: true` 可在门槛下放行 |
| `strategy` | `summary` | `summary`：Pi 摘要器 + 交接单作为 customInstructions；`handoff`：直接把交接单文档当压缩摘要（`session_before_compact`），不调摘要模型，省一次全量 prefill |
| `hardBlock` | `true` | 到紧急档（或压缩已排队）时，`tool_call` 封锁除 `compact_now` 外的全部工具；封锁后 `compact_now` 不受门槛限制 |
| `prune` | `true` | 过节点档后，在请求里把大的旧 tool 结果替换成短 stub（会话原文保留，可 recall）；裁过的保持裁掉，直到压缩 |
| `pruneKeepRecent` / `pruneMinChars` | `4` / `4000` | 保留最近 N 个 tool 结果不剪；小于该字符数不剪 |
| `status` | `true` | footer 状态条：`🗜️ N× · 620k to compact` / `due 82%` / `pending` / `compacted from 208k` |
| `recall` | `true` | 注册只读工具 `self_compact_recall`，按关键词/正则/entry id 查会话原始历史（含已折进摘要的旧消息） |
| `hotWindow` | `20` | 最近 N 次请求内碰过的 skill 在压缩时算"在用" |
| `refInlineK` / `skillBudgetK` | `2` / `6` | 续接里内联 skill 引用文件的单文件/总预算（k tokens） |
| `continuation` | `true` | 压缩后自动发送续接 prompt |
| `debounceMs` | `1500` | 轮末到压缩/自检的缓冲 |
| `retryDelayMs` / `maxRetries` | `2000` / `5` | 压缩失败重试 |
| `idlePollMs` / `maxIdleWaitMs` | `250` / `180000` | 等待空闲的轮询与总预算 |
| `rereadWindowMs` | `1800000` | 观测压缩后是否回读交接单的窗口 |
| `dataDir` | `''` | 状态目录，空 = `~/.pi/agent/self-compact` |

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
| `keep_skills` / `drop_skills` | | 继续用 / 已结束的 skill |
| `cold_next` | | 下一次请求缓存已冷（用更低冷缓存门槛） |
| `user_requested` | | 用户明确要求压缩（门槛下放行，需配置开启） |

## 数据

都在 `~/.pi/agent/self-compact/`（或 `dataDir`）：

- `handoff/<时间>-<节点>.md`：交接单（含语言规则、目标、常驻指令、决策、产物、待处理、最近 5 条用户原话）
- `log.jsonl`：每步一行（`armed`、`queued`、`host-compact`、`done`、`p-sample`、`continued`、`node-nudge`、`self-check`、`self-check:declined`、`stale`、`preempted`、`denied:*`、`gate:user`、`reread`、`reread-rate` 等）
- `profile.json`：学到的 P（按项目 cwd 与全局），以及每个 skill 的压缩次数与引用缺失次数

## 限制

- 子代理（`PI_SUBAGENT_CHILD=1`）不压缩，工具调用被拒；print/json 模式只有工具没有自动触发
- 压缩由 Pi 摘要器完成（交接单作为 customInstructions 附在摘要提示里；续接 prompt 再原文携带关键字段）
- 压缩是异步的：轮末到完成会有几秒；期间用户插话会跳过续接（压缩本身照常）
- Pi 的 `compaction` 需要可切出 `keepRecentTokens`（默认 20k）的会话长度，太短的会话会被记为 `skipped:no-range`

## 测试

```sh
npm test         # 28 个离线单测（fake Pi host）
npm run test:e2e # 真 Pi RPC + 本地 OpenAI 兼容 mock 服务端，端到端（summary + handoff + auto 三场景）
```

e2e 验证的是：真 Pi 进程加载本包 → 上下文越过门槛 → 模型调用 `compact_now` → 轮末 `ctx.compact` → 交接单落盘、日志 `armed → queued → [handoff-summary] → host-compact → done → p-sample → continued`、`profile.json` 学到 P、会话文件出现 `compaction` 条目、续接回合模型回复 `CONTINUATION-OK`；`summary` 场景断言摘要请求带着交接单指令，`handoff` 场景断言没有任何摘要请求且摘要就是交接单文档；最后 `self_compact_recall` 能在压缩后的会话里查回压缩前的 `E2E-FILLER`。

`auto` 场景不走手工触发：mock 模型在长任务里 `write` 到 `plans/auto-node.md`（strong 节点信号 `spec-plan`）→ 扩展检测到节点 → 轮末 `self-check` 消息 → mock 模型据此调用 `compact_now` → 排队 → 压缩 → 自动续接；断言日志含 `node-nudge → self-check → queued → self-check:compacted → host-compact → done → p-sample → continued`，且没有 `manual` 触发记录。`E2E_ONLY=auto` 可只跑该场景，`E2E_VERBOSE=1`/`E2E_KEEP=1` 可看事件流与保留临时目录。

## 借鉴（Pi 生态扫盘）

2026-12 扫过一圈 Pi 的 compaction / handoff 类扩展，已吸收的点：

| 来源 | 它做了什么 | 我们吸收成什么 |
|---|---|---|
| [disler/self-compact-pi-agent](https://github.com/disler/self-compact-pi-agent) | 硬闸门：到 cutoff 后除 `self_compact` 外所有工具被 block，逼模型先写交接 | `hardBlock`：紧急档（或压缩已排队）时 `tool_call` 封锁其他工具 |
| [jals1212/pi-compactor](https://github.com/jals1212/pi-compactor) | prune 旧 tool 输出；`handoff-only` 策略不调 LLM；footer `🗜️ N× · 620k to compact` 状态；`start fresh` 建议 | `prune` 旧 tool 结果 stub；`strategy: "handoff"`；footer 状态条（压缩次数/距门槛/已压/排队） |
| [martintsan/pi-handoff-chain](https://github.com/martintsan/pi-handoff-chain) | `session_before_compact` 直接拿交接文档当摘要（“free compact”） | 同上 `strategy: "handoff"` |
| [DavidEasden/pi-compact](https://github.com/DavidEasden/pi-compact) | 压缩后按 entry ID / 关键词回查原始历史 | 只读工具 `self_compact_recall`（query / 正则 / entry_id） |
| [lennartschoch/pi-cache-compact](https://github.com/lennartschoch/pi-cache-compact)、[proper-compact](https://pi.dev/packages/proper-compact) | 指出 Pi 默认摘要把每个 tool result 截断到 2000 字符；摘要请求冷启动烧 cache | `handoff` 策略完全绕开摘要器；交接单原文放 continuation，不依赖摘要 |
| [pi-compact-assistant](https://pi.dev/packages/pi-compact-assistant) | 门槛前不给模型工具，门槛后才声明 `compact`；mid-conversation system 消息下指令 | 未改（我们的工具常驻 + `context` 事件瞬时 custom 消息已有同样意图） |
| [pi-smart-compact](https://github.com/alpertarhan/pi-smart-compact) | folio 状态机、决策 Stable ID、归档与 undo | 太重未做；仅借鉴了“旧输出归档可回查”的思路 → `prune` + `recall` |
| [Chasen-Liao/pi-auto-compact](https://github.com/Chasen-Liao/pi-auto-compact)、[pi-midrun-compact](https://pi.dev/packages/pi-midrun-compact)、[@pify/compact](https://pi.dev/packages/@pify/compact) | 纯阈值自动压缩（中间不是模型决定时机） | 与本项目正交，不吸收 |

注意：npm 上已有一个同名的 `pi-self-compact@0.2.0`（2026-09，作者 someone else）。本包是本地目录包（`pi install D:/.../pi-self-compact`），不占 npm 名；将来要发布需改包名。

## License

MIT OR Apache-2.0（沿用 dsh-self-compact / claude-code-self-compact 的双许可）
