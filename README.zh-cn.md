# Evercontext

上下文近乎无限，在最合适的时刻压缩，花的 token 少得多。一个插件，支持 [Claude Code](https://claude.com/claude-code)、DeepSeek Harness（dsh）和 [Pi](https://pi.dev)。

[English](./README.md) | 简体中文

编程 agent 每发一次请求，都要把整个上下文重新发一遍。会话越长，每一步越贵。等窗口满了，宿主才自己压缩，而那一刻往往正改到一半。

Evercontext 压得更早，时机交给模型来挑：

- 会话安静下来、上下文又很大时，它私下问模型现在合不合适。模型说合适就压缩。你看不到这个问题，也不会多出一轮对话。
- 长任务做到一半时，模型调用 `compact_now`，自己写好交接单：你的规则（原话）、已定的决定、未完成的事、下一步。压缩完自动接着干。

所以任务有多长，会话就能开多久。压缩终究是写摘要，会丢细节。因此时机由模型判断，交接单存成文件，模型也知道去哪里查压缩前的原文。

> 状态：1.0.0-rc.1，候选版。哪些测过、哪些没测，见[限制](#限制)。它取代 claude-code-self-compact、dsh-self-compact 和 pi-self-compact。这三个插件提供同名工具，请先卸掉：[迁移说明](./docs/zh-cn/MIGRATION.md)。

## 怎么判断

所有的线都从 P 算起。P 是一次压缩刚做完时的上下文大小，按项目学习。

| 线 | 默认 | 到了会怎样 |
| --- | --- | --- |
| 下限 | P + 35k token | 低于它，`compact_now` 会被拒绝，除非是你要求压缩 |
| 安静线 | P + 70k | 一轮结束 3 分钟后，私下问模型。模型说等等，就等上下文再涨 10k 再问 |
| 提醒线 | P + 130k | 一轮进行中，用一行话请模型在下一个安全的步骤调用 `compact_now` |

P = 80k、模型价格比例常见时，三条线是 115k、150k 和 210k。

安静线和提醒线随缓存读的价格移动，因为大上下文每次请求花的就是这笔钱。缓存读相对输入越便宜，越值得晚点压：

| 缓存读价 / 输入价 | 例子 | 安静线 | 提醒线 |
| --- | --- | --- | --- |
| 0.02 | DeepSeek V4.1 Flash | P + 105k | P + 195k |
| 0.025 | Claude Fable 5.2 | P + 99k | P + 184k |
| 0.05 | Claude Opus 5.6、Sonnet 5.6，以及插件不认识的模型 | P + 70k | P + 130k |
| 0.1 | GPT-6 Luna | P + 49k | P + 92k |

比例来自各厂商公开的价格页，2026-12-23 读取。线由公式算出（`sqrt(0.05 / 比例)`，限制在 0.5 到 1.5 之间），没有做过实验调参。

这两条线还有上限：宿主自动压缩点的 80%，以及模型涨价点的 80%（例如 Claude Haiku 5.5 过 100k 就涨价）。任何一条线都不低于 P + 25k。Haiku 的比例也是 0.1，但它的线最高到 80k，P 超过 55k 时就是 P + 25k。窗口小的时候，宿主可能先压。宿主自己的压缩始终开着。

### 能省多少

上下文 400k 时，一次请求读的 token 是 100k 时的四倍，这是算术。账单上能省多少，取决于会话有多长、缓存热不热。这个版本和不装插件相比总共省多少，还没有测过。

最接近的数据来自其中一个旧插件的模拟：按 Opus 5.6 的价格，重放我们 14 天的 Claude Code 记录（1,502 个会话，38,549 次请求）。从“会提问的压缩”换成“安静压缩”后，超过 200k token 的请求少了一半，从 12% 降到约 6%，估算费用基本持平（$2,457 和 $2,460）。对比的两边都已经装了压缩插件，而且模拟的那个版本直接压缩，不像 Evercontext 会先问模型。

插件自己也有开销。私下提问要从缓存读一遍上下文，再写一个简短的回答。用量记在日志里，花了多少可以自己查。

## 安装

没有构建步骤，没有运行时依赖。

### Claude Code

```sh
claude plugin marketplace add w21180239/evercontext
claude plugin install evercontext@evercontext
```

然后重启 Claude Code。

### dsh

```sh
dsh plugin --profile <name> add github:w21180239/evercontext
```

然后重启 dsh。需要 dsh 0.3.0-alpha.1 或更新，低于 0.4。

### Pi

```sh
pi install git:github.com/w21180239/evercontext
```

然后重启 Pi，或输入 `/reload`。

### 确认装好了

在会话里输入 `/evercontext`，会显示上下文大小和各条线。dsh 走 ACP 时没有斜杠命令，Orca 就是这样运行它的。这时改问模型有没有 `compact_now` 这个工具。

### 固定版本

上面的命令跟随 main 分支。要停在某个版本，加上它的 tag：

| 宿主 | 带 tag 的来源 |
| --- | --- |
| Claude Code | `marketplace add` 里写 `w21180239/evercontext@<tag>` |
| dsh | `github:w21180239/evercontext#<tag>` |
| Pi | `git:github.com/w21180239/evercontext@<tag>` |

## 设置

全部可选。值无效时用默认值，并会提示（dsh 上只写进日志）。

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | `false`：没有工具，不提问，不提醒 |
| `language` | 不设 | `en` 或 `zh`：插件自己的文字和对话的语言。不设时文字用英文，对话语言自动识别 |
| `quietCompact` | `true` | `false`：不私下提问，`compact_now` 和提醒照旧 |
| `quietAfterMin` | `3` | 一轮结束后几分钟才问 |
| `quietGainK` | 按价格 | 安静线比 P 高多少千 token |
| `steerGainK` | 按价格 | 提醒线比 P 高多少千 token |
| `releaseStopHooks` | `false` | 仅 Claude Code。`/goal` 之类的 Stop hook 不让一轮结束时，排队的压缩可以结束它。只在允许插件挂 Stop 的环境有效 |
| `dataDir` | 见[文件](#文件) | 仅 dsh 和 Pi |
| `strategy` | `summary` | 仅 Pi。`handoff`：`compact_now` 之后直接用交接单当摘要，不再请求模型写摘要 |
| `recall` | `true` | 仅 Pi。`evercontext_recall` 工具，搜索会话的完整历史 |
| `status` | `true` | 仅 Pi。底栏 |

Claude Code 在 shell 里设，这里的值都写成字符串：

```sh
echo '{"language": "zh", "quietAfterMin": "5"}' | claude plugin configure evercontext@evercontext --values-stdin
```

dsh 写在 profile 的 `cordis.patch.yml`：

```yaml
- id: evercontext
  config:
    quietAfterMin: 5
```

Pi 写在 `~/.pi/agent/settings.json`：

```json
{ "evercontext": { "quietAfterMin": 5 } }
```

改完重启宿主。在 Claude Code 上，环境变量 `DISABLE_COMPACT=1` 也会关掉插件。

## 命令

| 命令 | 作用 |
| --- | --- |
| `/evercontext` | 显示上下文大小和各条线 |
| `/evercontext now` | 立即压缩，不问模型 |

也可以直接叫模型压缩。上下文还低于下限时，能弹对话框的宿主会请你确认。

## 文件

| 宿主 | 目录 |
| --- | --- |
| Claude Code | `~/.claude/evercontext` |
| dsh | `$DSH_HOME/evercontext`，默认 `~/.dsh/evercontext` |
| Pi | `<agent 目录>/evercontext`，默认 `~/.pi/agent/evercontext` |

- `log.jsonl`：每个事件一个 JSON 对象，包括每次判断的理由和 token 用量、每次压缩前后的大小、每次失败。超过 2 MB 移到 `log.1.jsonl`。每种记录见 [LOG-FORMAT](./docs/zh-cn/LOG-FORMAT.md)。
- `handoff/`：交接单，里面有你的第一条消息和最近几条消息的原文。
- `profile.json`：学到的大小，按项目路径存。
- Claude Code 上还有 `<会话 id>/intent.md`：会话的第一条消息。

插件自己不联网，也不上报任何数据。私下提问和摘要都经由宿主，发给会话正在用的模型。交接单不会自动删除。

想看它判断了什么、为什么，用 [jq](https://jqlang.org)：

```sh
jq -c 'select(.result | test("^(judge|quiet|queued|done)"))' ~/.claude/evercontext/log.jsonl
```

## 限制

- 只在主会话里工作：终端、Orca 聊天、dsh 的 web 应用和 ACP 客户端、Pi 的 RPC 模式。子代理和一次性运行（`claude -p`、`dsh headless`、dsh SDK、Pi 的 print 和 JSON 模式）不管。
- 插件看不到你在打字，所以安静压缩可能在你写消息时开始。消息会在压缩后得到回答。Pi 的 RPC 模式在压缩期间拒收消息，客户端要重发。
- dsh 的摘要器不接受指令。交接单和模型的备忘在压缩后交还给模型，影响不到摘要怎么写。
- dsh 没有底栏和对话框。模型填的 `user_requested` 标志会被直接采信，并记入日志。
- 有些网关和虚拟模型不报价格，名字插件也不认识，就按 0.05 的线走。如果不合适，请自己设 `quietGainK` 和 `steerGainK`。

测试环境是 Windows 11，Claude Code 2.1.357、dsh 0.3.0-rc.4、Pi 1.10.0。单元测试和契约测试在 Linux 和 macOS 上也跑，真实宿主里的检查只在 Windows 上跑过。

这些检查大多用脚本模型。真实模型只有几次短测：每家宿主各跑过一次 `compact_now` 和续接；私下提问跑过一次，在 Claude Code 上，98k token。

没有验证过的：

- dsh 和 Pi 上用真实模型私下提问；任何一家在大上下文里用真实模型跑 `compact_now`。
- Claude Code 在终端里用真实模型的会话，以及由 Orca 自己启动的会话。两种都用脚本模型测过，后一种是设好 Orca 的环境变量来测的。
- dsh 的终端应用是社区包，按一次 Esc 没能停下正在进行的压缩。

## 卸载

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

在 dsh 上，如果往 `cordis.patch.yml` 加过 `evercontext` 那一行，也要删掉。数据目录会留着，需要时自己删。

## 开发

```sh
npm ci
npm run check        # 类型、版本、core 纯净、ASCII
npm test             # core、dsh、Pi；需要 Node 24 或更新
npm run test:claude  # Claude Code；需要 claude CLI
```

内部结构和实测的宿主行为见 [DESIGN](./docs/zh-cn/DESIGN.md)。改动见 [CHANGELOG](./CHANGELOG.md)（英文）。

## 许可证

[MIT](./LICENSE-MIT) 或 [Apache-2.0](./LICENSE-APACHE)，任选其一。
