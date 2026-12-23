# 设计

## 结构

仓库根目录就是三家宿主共用的包。JavaScript 加 JSDoc 类型，没有构建步骤，没有运行时依赖。

| 部分 | 作用 |
| --- | --- |
| `core/` | 与宿主无关的逻辑。不 import `node:`，不用宿主的全局对象，因为它也在 Claude Code 的 mod 运行时里跑。由 `npm run check` 检查 |
| `core/controller.js` | 状态机：接收宿主事件，做决定，再通过 `Session` 回调宿主 |
| `core/types.d.ts` | 契约：`Host` 和 `Session` 由 adapter 交给 core，`SessionControl` 是它拿回来的 |
| `hosts/claude/` | Claude Code mod，经 `.claude-plugin/plugin.json` 和 `hooks/hooks.json` 加载 |
| `hosts/dsh/` | dsh 插件和它的 bundle patch，经 `package.json` 的 `exports` 和 `dsh.bundle` 加载 |
| `hosts/pi/` | Pi 扩展，经 `package.json` 的 `pi.extensions` 加载 |
| `hosts/node-files.js` | dsh 和 Pi 共用的文件访问：先写临时文件、加锁更新、Windows 文件占用时重试、轮转 |
| `hosts/orca-text.js` | Orca 往会话里打的内容，三家共用：邮件、自动化运行、提醒，以及它在消息前后加的说明 |
| `hosts/typed-text.js` | 用户自己打的字，dsh 和 Pi 用：去掉 Orca 发的内容、注入的上下文、粘贴块和摘要 |

## core 里的决定

P 是一次压缩刚做完时的上下文大小。每条线都是在它之上的增量。

| 主题 | 行为 |
| --- | --- |
| 线 | 下限 P + 35k，安静线 P + 70k，提醒线 P + 130k。后两条乘以 `clamp(sqrt(0.05 / ratio), 0.5, 1.5)`，ratio = 缓存读价 / 输入价。用户设的增量不缩放 |
| 价格 | 先用宿主给的，再查 `core/lines.js` 里唯一的一张表（表上注明来源和日期），都没有就用倍数 1 |
| 上限 | 安静线和提醒线不超过宿主上限与模型涨价点两者中较小者的 0.8 倍，也不低于 P + 25k。涨价点总是查表，宿主给了价格也一样，因为宿主不报告它。用户设的增量同样受限 |
| 学习 P | EWMA 0.3，离群值 0.1，同一侧连续三个离群值就重新开始。取值顺序：本会话；项目，满 3 个样本；全部项目，满 3 个样本；猜测。猜测优先用宿主能读到的提示词开头，否则用新对话的第一个请求，最多 150k |
| 安静压缩 | 一轮结束 3 分钟后私下问模型。回答 WAIT 或没有结论，再涨 10k 才问。提问在 120 秒后或有任何动静时结束。宿主剪裁后上下文落回线下，可以再问。失败 30 秒后重试一次；不能重试的失败按 WAIT 处理 |
| 提问的开销 | 用量缺失或全为零时记作 `unknown`：中止的提问报告为零，但输入其实已经发出 |
| `compact_now` | 一轮结束 1.5 秒后执行，重试 5 次，间隔 2 秒。有新一轮占用空闲时不消耗次数。第二次调用取代第一次。之后又有 3 次以上其他工具调用就作废 |
| 最终失败 | 提交下一步和交接单路径，任务继续。用户已经发话时只留一条备注。用户中止时什么都不提交 |
| 没有回应 | 压缩 10 分钟还没结束就中止，按最终失败处理。如果它之后又完成了，由宿主的事件报告 |
| 用户在此期间发话 | 在两轮之间，或压缩进行中：他们的消息会开新的一轮，所以什么都不提交。如果宿主要到压缩之后才报告这条消息，续接就等宿主的队列空了再提交。发进正在运行的一轮：那一轮照常结束，任务会续接，文字里写明以用户的消息为准 |
| 续接失败 | 宿主拒绝提示词时告知用户，同样的文字随他们的下一条消息带上 |
| 别的压缩先发生 | 依据宿主的事件判断，从不看大小，因为宿主也会剪裁工具结果。它导致我们的压缩失败时也算。任务从交接单续接 |
| 低于下限 | 拒绝。带 `user_requested` 时，有对话框就由对话框决定，没有就采信标志，并记为 `early` |
| 必填字段 | 只有 `node` 和 `next_step`，schema 里也一样。Pi 在 core 看到调用之前就校验 schema，多标必填会拒掉 core 能接受的调用。其余字段由工具说明来要求 |
| 裁剪 | 摘要指令以 8,000 字符为目标。依次裁掉：已完成、最早的用户消息、丢弃的支线、教训、最初的需求、决定、产物。常驻指令、待处理、下一步和语言约定从不裁剪，所以单是它们就可能超出 |
| 关闭 | 不声明工具，工具说明也就不花 token |

### 对话语言

`compact_now` 填的优先，其次是设置的语言，最后是自动识别。识别没有把握时，任何文字都不提对话语言。

- 只算正文。先去掉 `[Image #1]` 占位符、代码、路径、URL、命令、日志、引用、JSON、带标签的块和 `[方括号]` 系统行，再去掉标识符。
- 一行里有中文字符，且不少于英文词数，或者没有英文虚词，就算中文。有虚词的才算英文行。假名、谚文、带重音的拉丁字母和其他文字两者都不是；但中文行里出现一个带重音的名字或乘号之类的符号，仍然算中文。
- 一条消息的各行必须一致。在最近 20 条加第一条里，只要有一个中文字符就排除英文，因为英文也会以邮件和提醒的形式到来，宿主不一定分得清是不是人打的。中文的票数至少要和英文一样多。
- 识别出的语言在每次压缩时重新判断；其间用户换了语言，就先弃用。

如果一个会话只有没有标记的英文邮件，仍会算作英文。宿主允许时，adapter 必须从 `userTexts` 里去掉这类文字；设置 `language` 可以避开这个问题。

### core 和宿主之间的接口

契约在 `core/types.d.ts`。其中不那么显然的部分，理由如下：

| 部分 | 理由 |
| --- | --- |
| `createController` 接收 `resolveConfig` 的结果，不是原始设置 | 无效设置由 core 统一报告一次 |
| `Session.confirm` 可选，按会话决定 | Claude Code 上的 Orca 聊天没有对话框 |
| `caps.exactAfter` | 只有 dsh 能在压缩后立刻量出下一个请求的大小 |
| `caps.toolResultChars` | 只有 Pi 的摘要器会截断工具结果，私下提问要说明这一点 |
| `Session.head` | Pi 可以在量到任何数值之前，用提示词估计 P |
| `Usage.model` | 比例表和涨价点要用 |
| `Usage.messages` | 区分新对话的第一个请求和恢复的对话 |
| `CompactResult.unconfirmed` | Orca 聊天压缩后可能没有回执，下一个请求如果仍然很大，就不能当成 P 来学 |
| `Session.status` 总是收到带文字的状态，`idle` 也有 | 文字共用，Pi 的底栏还要显示离安静线多远 |
| `Session.userTexts().recent` 尽宿主所能往前取 | 语言识别要能越过一连串邮件 |
| `step` 和 `toolResult` 不返回内容，`lines` 是单独的调用 | 提醒在请求结束时产生，却要随之后的工具结果送出，那时 `compact_now` 可能已经在排队。dsh 只能在下一步送，Claude Code 只能随文本结果送，所以由 adapter 在能送出时来取 |
| `Files.append` 接收轮转的大小 | 轮转规则只有一条，而文件大小只有 adapter 看得到 |
| `Files.write` 和 `update` 写明 Windows 上的重试 | 见下面的实测 |

## dsh 和 Pi adapter 里的决定

| 主题 | dsh | Pi |
| --- | --- | --- |
| 一轮 | `session/event` 里的 `turn/start` 到 `turn/end`。`agent/status` 会把几轮并成一次 | `agent_start` 到 `agent_settled`。一次运行里 `agent_start` 可能重复 |
| 用户发话 | `agent/inbox/inserted`，压缩期间也会来 | `input`，然后 `before_agent_start`。来自扩展的输入不算用户的 |
| 大小 | 每个请求之前量。第一个回答之前宿主不知道大小，所以由第一轮的结束来报告 | 回答里的用量 |
| 压缩后的大小 | 立刻量，当作 P 学习 | 从下一个请求学 |
| 私下提问 | 上一个请求加一条消息，走 `ctx.llm` | 上一个请求加一条消息，走模型注册表 |
| 模型自己的备忘 | 压缩写进日志后放进 inbox，留给下一轮，因为摘要器不接受指令。压缩失败就不留备忘 | 写进摘要指令 |
| 压缩引擎 | 先用会话 preset 的，再用 agent 的，最后用全局的。都没有时，`compact_now` 答复不可用 | `ctx.compact` |
| 价格 | core 里的表 | `model.cost`，全为零时除外 |
| 不工作的场合 | headless 和 SDK 运行、子代理 | print 和 JSON 模式、子代理 |
| 独有 | | `compact_wise_recall` 读取压缩前的原文；`strategy: "handoff"` 时用交接单代替摘要 |
| 设置 | `compact-wise` 行的 `config` | `settings.json#compact-wise` |

粘贴的部分如果没有标记，两家都分不出它和打字的区别。在 Pi 上，别的扩展以用户身份发的消息，在历史里看起来也像是打的。

### 测试

`tests/contract/scenarios.js` 是每个 adapter 都必须做到的，`sessions.js` 是 dsh 和 Pi 还要做到的，`tests/hosts/` 测某一家特有的行为；两者都用脚本化的宿主替身。`tests/live/e2e.js` 在装好的宿主里跑 dsh 和 Pi adapter，`tests/live/claude.js` 跑 Claude Code adapter。

`tests/core/` 用假宿主和假时钟。`node tests/mutate.js` 在副本上每次改坏 core 的一处，改动没被发现，或有 core 测试从未失败过，它就报错。

整段对话写成一张契约场景表，用真实的 adapter 和 core 来跑，只替换宿主。`tests/hosts/claude.test.ts` 放只有 Claude Code adapter 才有的行为。`node tests/mutate-claude.js [text]` 用同样的办法改坏这个 adapter，需要 `claude` CLI。

## Claude Code adapter

| 主题 | 行为 |
| --- | --- |
| 压缩 | 终端里用 `$.session.compact`。Orca 聊天以 headless 方式运行会话，用 `/compact` 命令 |
| Orca 聊天里的回执 | adapter 自己的 `session.compact` hook 看到的结果或错误；没有就看是否多了一条摘要消息；再没有就看上下文是否小了 25k token 以上；都没有就记为 `unconfirmed` |
| 续接 | 在 Orca 聊天里，`session.state` 变为 `idle`，也就是宿主队列空了，才提交续接。终端会先变为 idle，稍后才取用压缩期间打的字，所以在终端里要保持 idle 0.5 秒。用户的提示词先到就由它取代续接，邮件则先回复。后台 agent 也会让会话保持 busy，所以 5 秒内没有任何一轮在运行也算空闲 |
| Orca 聊天压缩后的大小 | 文字和 `done` 里都不写：宿主不告诉插件，`$.session.usage()` 在下一个请求之前仍是旧值 |
| 用户停止 | 我们的压缩进行中，收到 `source: 'user'` 的 `session.stop`。不靠错误文字判断 |
| 谁开的这一轮 | 看提示词的来源。发进运行中一轮的提示词按文字记住，因为它之后可能自己开一轮 |
| `userTexts` | 只有用户打的字：Orca 发的内容（agent 邮件、自动化运行、关于它自己文件的说明）、hook 上下文、提醒、粘贴块、命令输出、摘要和插件提交的提示词都去掉。斜杠命令的参数多于一个词时保留，例如 `/goal fix the build` |
| 新对话 | 第一个请求时看 `$.session.messages()` 的长度 |
| `compact_now` 和 `/compact-wise` | 在终端和 Orca 聊天里注册。别处没有人能回应，注册了只是白花 token |
| `/compact-wise now` | 立刻回应，一秒后压缩，因为在命令自己的一轮里压缩会等自己。结果用 toast 显示 |
| Stop hook | `releaseStopHooks: true` 时，如果有压缩在排队，阻止结束的 Stop hook 会被否决。强制结束后没压成，下一次就要等它自己结束。默认关闭 |

## 实测的宿主行为

2026-12-23 在 Windows 11 上测得，Claude Code 2.1.356、dsh 0.3.0-rc.4、Pi 1.10.0，都对着本地 mock 模型。宿主升级后请重跑：

```sh
node tests/live/install.js   # 从 GitHub 真实安装到一次性 profile
node tests/live/probe.js     # 下面这张表
node tests/live/e2e.js       # dsh 和 Pi adapter 的运行，以及事件顺序
```

前两个接受 `claude`、`dsh` 或 `pi` 作参数，`e2e.js` 接受 `dsh-quiet` 之类的场景名。都需要 PATH 上有宿主的 CLI，不在 CI 里跑。`install.js` 和 `e2e.js` 会给出通过或失败；`probe.js` 只打印测量值，用来和本页对照。

| 问题 | 答案 | 结论 |
| --- | --- | --- |
| 根目录能当包装上吗？ | 三家都能：marketplace 安装、`dsh plugin add github:`、`pi install git:`。各自加载自己的 adapter，并通过 `core/` 写日志 | 布局成立 |
| Pi 接受普通 JSON Schema 的工具参数吗？ | 接受。schema 原样到达模型。参数先转换（`"3"` 变 `3`，可选字段里的 `null` 去掉）再校验；模型会收到校验错误，`execute` 不会被调用 | core 里只有一份 schema，不需要 `typebox` |
| `$.model.fork` 能中止吗？ | 能，传 `{ signal }`。约 20 ms 内返回 `{ isAnswered: false, reason: 'aborted' }`，并关闭 HTTP 请求。signal 事先已中止时什么都不发 | 三家的 `Session.ask` 都接收 `AbortSignal` |
| `$.model.fork` 返回用量吗？ | 有回答时返回：`input_tokens`、`cache_read_input_tokens`、`cache_creation_input_tokens`、`output_tokens`。中止的 fork 报告为零，即使 API 已经发回输入用量 | 记录有回答的提问的用量。中止的开销是未知，不是零 |
| `$.fs.rename` 是原子的吗？ | 对读者来说是：5,000 多次读取里没有残缺或缺失，而普通的 `$.fs.write` 在 216 次里有 118 次残缺。在 Windows 上，别的进程开着目标文件时会报 `EPERM`（持续有读者时 150 次里 34 次，没有读者时 150 次里 0 次），目标文件保持完整。10、20、30 ms 的重试就够了 | `Files.write` 先写临时文件，再重命名并重试 |
| dsh 怎么表示 Esc？ | `session/event` 送来 `turn/end`，带 `reason: { kind: 'aborted', reason: { kind: 'user' } }`。`agent/status` 只说 `idle`，和任何一轮结束后一样 | dsh adapter 从 `turn/end` 取 `turnEnd({ aborted })`，不看 `agent/status` |
| 装好的插件能解析到 dsh 自己的包吗？ | 能：`@deepseek-ai/dsh-llm` 和 `@deepseek-ai/dsh-compaction` 可以 import，尽管 pnpm 没有把它们装进 profile | 它们仍是可选的 peer 依赖 |

### Claude Code 压缩期间

2026-12-23 在 Windows 11 上测得，Claude Code 2.1.357，本地 mock 模型，分别在终端里和设了 Orca 环境变量的 headless 会话里：

```sh
npm install --no-save node-pty        # 终端那一半需要它
node tests/live/claude.js             # 全部场景，同一时间只有一个宿主进程
LIVE_EVENTS=1 node tests/live/claude.js quiet   # 只跑一组，并显示宿主发出的事件
```

| 问题 | 答案 | 结论 |
| --- | --- | --- |
| 事件按什么顺序来？ | `prompt.submit`、`turn.start`、`turn.step`、`classic.Stop`、`turn.complete`、`session.compact`，然后是续接的 `prompt.submit`（来源 `plugin`）和 `turn.start` | 和 core 假设的顺序一致 |
| 我们的压缩带哪种 trigger？ | `$.session.compact` 是 `plugin`，Orca 聊天里的 `/compact` 是 `manual` | 靠指令内容认出自己的压缩，不能只看 trigger |
| 压缩失败是什么样？ | 宿主把摘要请求重复 4 次。之后 `session.compact` 抛出 `Error during compaction: API Error: 400 ...`，`$.session.compact` 拒绝。`/compact` 的 `$.command.run` 则像成功了一样返回 | Orca 聊天里从 `session.compact` hook 取错误 |
| 停止是什么样？ | 先来 `session.stop`，带 `source: 'user'` 和 `via: 'terminal'` 或 `'client'`，然后压缩抛出 `API Error: Request was aborted.`，`$.session.compact` 以 `Compaction canceled.` 拒绝 | 以 `session.stop` 为准 |
| 发进运行中一轮的文字会怎样？ | 终端：`prompt.submit` 立刻到来，带 `turnId`；这一轮没有用上它，它就开下一轮。Orca 聊天：`prompt.submit` 在这一轮结束后才来 | 两种情况都由用户接手，不发续接 |
| `/compact` 运行时发到 Orca 聊天的消息会怎样？ | `prompt.submit` 在 `$.command.run` 返回后 0.1 到 0.3 秒才来。之前没有事件报告它，但 `session.state` 一直是 `busy`；没有消息时 0.1 秒内变为 `idle`。插件在这中间提交的提示词排在这条消息之后，而且该插件看不到自己的 `prompt.submit`（真实模型） | 续接等到 `idle` |
| `$.session.compact` 运行时在终端打的字呢？ | 压缩结束时 `session.state` 变为 `idle`，`prompt.submit` 在 70 到 160 毫秒后才来。没有队列记录，也没有能列出队列的调用 | 在终端里续接再等 0.5 秒 |
| `turn.start` 的文字是什么？ | 和 `prompt.submit` 里的一样。插件的提示词前面有 `The compact-wise plugin sent a message: `。斜杠命令在 `prompt.submit` 里是原样，在这里和消息列表里带 `<command-name>` 标签 | 把命令还原成打字的样子后，可以按相等来匹配 |
| 压缩后 `$.session.messages()` 列出什么？ | 旧消息还在，多出一条以 `This session is being continued` 开头的。Orca 聊天还会加上 `/compact` 那行和它的输出 | 消息变少不能当回执，多一条摘要才能 |
| 第一个请求的 `messageCount` 是多少？ | headless 会话 11，终端 12：附件和提醒也算在内 | 不用它判断新对话 |
| 摘要请求和 `$.model.fork` 会触发 `turn.step` 吗？ | 不会 | 不需要为压缩过滤 step |
| mod 能否决 Stop hook 吗？ | 能，在 `classic.Stop` 上返回 `preventContinuation` 会结束这一轮。不这样做，宿主在连续 9 次阻止后放弃 | `releaseStopHooks` 有效 |
| 以 API 错误结束的一轮报告什么？ | `turn.complete`，`isAborted: false`，原因 `error` | 算正常结束，排队的请求照样执行 |
| `UserPromptSubmit` hook 拦下提示词会怎样？ | `prompt.submit` 已经发出，结果里有 `drop`，不会开新的一轮 | 用户已经发话：排队的请求会压缩，然后等用户 |
| 用 `--plugin-dir` 加载的 mod 怎么拿到选项？ | 从设置的 `pluginConfigs` 里，键是 `compact-wise@inline` 或 `compact-wise` | live 测试用的就是它 |

### dsh 和 Pi 的事件顺序

由 `tests/live/e2e.js` 记录。`**` 表示插件日志里的一行。dsh 以 ACP 应用（Orca 启动的就是它）和 web 应用两种方式运行，顺序相同。

| 情况 | dsh | Pi |
| --- | --- | --- |
| 用户的一轮 | `inbox/inserted`、状态 running、`turn/start`、`inbox/claimed`、`user/message`、请求、`turn/end`、状态 idle | `input`、`before_agent_start`、`agent_start`、请求、`agent_end`、`agent_settled` |
| 安静压缩 | 提问、** judge:compact、`compaction/start`、摘要请求、`user/message`（检查点）、`compaction/end`、备忘进 inbox、** quiet。下一轮把备忘和用户的消息一起取走 | 提问、** judge:compact、`session_before_compact`、摘要请求、`session_compact`、** quiet |
| `compact_now` | ** queued、`turn/end`、1.5 秒、同上的压缩、续接进 inbox、`turn/start`、** done、** continued | ** queued、`agent_settled`（工具结束了这次运行，没有更多请求）、1.5 秒、压缩、0.1 秒、续接运行、** done、** continued |
| 执行前用户发话 | 他们那一轮完整跑完，1.5 秒后压缩。不续接 | 相同 |
| 执行中用户发话 | `inbox/inserted` 立刻到来；这一轮在 `compaction/end` 之后开始。不续接。摘要失败时，他们那一轮在完整上下文里跑，重试继续 | TUI 把消息排队，在 `session_compact` 之后发出。不续接。RPC 模式会拒绝 |
| 摘要最终失败 | 六对 `compaction/start` 和带错误的 `compaction/end`，间隔 2 秒，** failed、** resumed、在完整上下文里跑一轮 | 六次 `session_before_compact`，没有 `session_compact`，之后相同 |

- 会话第一次回答之前，dsh 不报告上下文窗口。只在请求前测量的 adapter，看不到只有一个请求的第一轮。
- ACP 应用没有 preset，所以引擎是全局的。web 应用里，每个会话的 preset 挂自己的引擎，插件只能通过 `agentPresets` 找到。
- ACP 应用的模型来自它自己那一行，不是默认模型。
- 如果最近的部分（`keepRecentTokens`）已经装下整个会话，Pi 就不压缩，`ctx.compact` 报 "Nothing to compact"。

这些测量的局限：

- 压缩后的上下文是 2.6k 到 3k token。那是 mock 的短摘要，说明不了真实模型下的 P。
- headless 会话由测试启动，设了 Orca 的变量，不是 Orca 自己启动的。
- 对话消息太少时，拒绝是以 `skip` 还是以错误的形式到来，没有测。adapter 把两者都当作最终结果。
- Claude Code 用真实模型：跑过一个设了 Orca 变量的 headless 会话。`compact_now` 在窗口的 6.8% 处执行，用了 4.6 秒，任务续接成功；98k token 时的私下提问得到 COMPACT，随后完成了安静压缩。终端里没有跑过。
- dsh 和 Pi 用真实模型（DeepSeek V4.1 Flash）：各在自己的 TUI 里跑过一次 `compact_now` 和续接，上下文 3k 到 10k token。没有在那里用真实模型做过私下提问。
- web 应用是通过浏览器请求最终调用的控制器方法来驱动的，没有经过浏览器。
- TUI 是对着 mock 手动操作的，不是 `e2e.js` 跑的：一次压缩加续接（Pi 只用真实模型做过），以及压缩期间打字。dsh 的 TUI 是社区包，0.21.3，没有声明支持 dsh 0.3.0-rc.4，是在豁免下运行的。
- 在 Pi 的 TUI 里按一次 Esc 会停下压缩，之后不续接。在 dsh 的 TUI 里按一次或两次 Esc 都停不下来：凡不是它自己发起的压缩，它都标成不可取消。

### probe 的局限

- dsh 的 probe 调用的是 web 客户端停止请求最终调用的 `agent.cancel({ kind: 'user' }, { keepInbox: true })`，没有真的按键；web 客户端把停止绑在 Esc Esc 上。
- dsh 的一轮还可能因 `parent`、`hook` 或 `disposed` 中止。这些原因在 dsh 的源码里，没有触发过。
- 缓存读取来自 mock。fork 是否读到真实的提示词缓存，这里没有测。
- 临时文件加重命名保护的是读者，挡不住两个写者互相覆盖；在 Claude Code 上 `Files.update` 要靠 `ifVersion`，那时读者可能看到不完整的文件。

## 之前的插件

CompactWise 取代了三个独立的插件。Pi 插件的历史在这里，tag 是 `history/pi`。Claude Code 和 dsh 插件的历史在各自的仓库里。
