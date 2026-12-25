<div align="center">

<img src="./repo-assets/logo.svg" width="96" alt="CompactWise 标志">

# CompactWise

**在合适的时机自己压缩上下文，节省 token。支持 Claude Code、DeepSeek Harness 和 Pi：时机由模型挑，任务有多长，会话就能开多久。**

[快速开始](#快速开始) · [会看到什么](#会看到什么) · [设置](#设置) · [隐私](#隐私) · [限制](#限制) · [文档](./docs/README.md) · [English](./README.md) | 简体中文

[![License](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg?style=flat)](#许可证)
[![CI](https://img.shields.io/github/actions/workflow/status/PettingFishV/compact-wise/ci.yml?branch=main&style=flat&label=CI)](https://github.com/PettingFishV/compact-wise/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/PettingFishV/compact-wise?include_prereleases&style=flat)](https://github.com/PettingFishV/compact-wise/releases)
[![Stars](https://img.shields.io/github/stars/PettingFishV/compact-wise.svg?style=flat)](https://github.com/PettingFishV/compact-wise/stargazers)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-tested%20on%202.1.357-D97757.svg?style=flat)](#环境要求)
[![DeepSeek Harness](https://img.shields.io/badge/dsh-0.3-4D6BFE.svg?style=flat)](#环境要求)
[![Pi](https://img.shields.io/badge/Pi-tested%20on%201.10.0-0E645C.svg?style=flat)](#环境要求)

</div>

装上 CompactWise，上下文近乎无限：它会一次次压缩，每次都在模型挑的时机。每次压缩终究是写摘要，会丢细节。因此时机由模型判断，任务中途写的交接单存成文件，模型也知道去哪里查压缩前的原文。

> 状态：1.0.1。哪些测过、哪些没测，见[限制](#限制)。1.0.0 之前它叫 evercontext。它取代 claude-code-self-compact、dsh-self-compact 和 pi-self-compact。这些插件提供同名工具，请先卸掉：[迁移说明](./docs/zh-cn/MIGRATION.md)。

## 为什么需要它

编程 agent 每发一次请求，都要把整个上下文重新发一遍。会话越长，每一步越贵。等窗口满了，宿主才自己压缩，而那一刻往往正改到一半。

上下文 400k 时，一次请求读的 token 是 100k 时的四倍。CompactWise 压得更早，挑模型认为丢不了多少东西的时候。账单上能省多少，取决于会话有多长、缓存热不热。这个版本和不装插件相比总共省多少，还没有测过。最接近的数据是一个旧插件的模拟，见[各条线与价格](./docs/zh-cn/LINES.md#能省多少)。

## 工作原理

<p align="center"><img src="./repo-assets/flow.svg" alt="CompactWise 按上下文大小做判断（图中文字为英文）。过了安静线，私下问模型现在合不合适；模型同意就压缩，然后等你。过了提醒线，用一行话请模型调用 compact_now；模型写好交接单，压缩后接着干。从下限往上，模型也可以主动调用 compact_now。每次压缩后，上下文回到 P 附近。" width="100%"></p>

1. 会话安静下来、上下文又很大时，插件私下问模型现在合不合适。模型说合适就压缩。你看不到这个问题，也不会多出一轮对话。
2. 长任务做到一半时，模型调用 `compact_now`，自己写好交接单：你的规则（原话）、已定的决定、未完成的事、下一步。压缩完自动接着干。

所有的线都从 P 算起。P 是一次压缩刚做完时的上下文大小，按项目学习。

| 线 | 默认 | 到了会怎样 |
| --- | --- | --- |
| 下限 | P + 35k token | 低于它，`compact_now` 会被拒绝，除非是你要求压缩 |
| 安静线 | P + 70k | 一轮结束 3 分钟后，私下问模型。模型说等等，就等上下文再涨 10k 再问 |
| 提醒线 | P + 130k | 一轮进行中，用一行话请模型在下一个安全的步骤调用 `compact_now` |

P = 80k、模型价格比例常见时，三条线是 115k、150k 和 210k。安静线和提醒线随模型的缓存价格移动，并且低于宿主自动压缩的大小。窗口小的时候，宿主仍可能先压。宿主自己的压缩始终开着。价格表和公式见[各条线与价格](./docs/zh-cn/LINES.md)，内部结构见 [DESIGN](./docs/zh-cn/DESIGN.md)。

## 环境要求

| 宿主 | 版本 |
| --- | --- |
| [Claude Code](https://claude.com/claude-code) | 在 2.1.357 上测过 |
| DeepSeek Harness（dsh） | 0.3.0-alpha.1 或更新，低于 0.4。在 0.3.0-rc.4 上测过。它的插件命令需要 `PATH` 里有 [pnpm](https://pnpm.io) |
| [Pi](https://pi.dev) | 在 1.10.0 上测过 |

没有构建步骤，没有运行时依赖。

## 快速开始

### Claude Code

```sh
claude plugin marketplace add PettingFishV/compact-wise
claude plugin install compact-wise@compact-wise
```

然后重启 Claude Code。

### dsh

```sh
dsh plugin --profile <name> add github:PettingFishV/compact-wise
```

然后重启 dsh。

### Pi

```sh
pi install git:github.com/PettingFishV/compact-wise
```

然后重启 Pi，或输入 `/reload`。

### 确认装好了

在会话里输入 `/compact-wise`，会显示上下文大小和各条线。dsh 走 ACP 时没有斜杠命令，Orca 就是这样运行它的。这时改问模型有没有 `compact_now` 这个工具。

### 固定版本

上面的命令跟随 main 分支。要停在某个版本，加上它的 tag：

| 宿主 | 带 tag 的来源 |
| --- | --- |
| Claude Code | `marketplace add` 里写 `PettingFishV/compact-wise@<tag>` |
| dsh | `github:PettingFishV/compact-wise#<tag>` |
| Pi | `git:github.com/PettingFishV/compact-wise@<tag>` |

### 从本地克隆安装

适合宿主连不上 GitHub 的机器，或者要改代码时。`<path>` 是克隆目录的绝对路径：

```sh
git clone https://github.com/PettingFishV/compact-wise.git
```

| 宿主 | 命令 |
| --- | --- |
| Claude Code | `claude plugin marketplace add <path>`，再 `claude plugin install compact-wise@compact-wise` |
| dsh | `dsh plugin --profile <name> add link:<path>`。pnpm 会警告 peer dependencies，插件照常加载 |
| Pi | `pi install <path>`。Pi 可能把它存成相对路径。卸载用 `pi remove <path>` |

三家都直接从克隆目录加载插件，所以目录要留在原处。`git pull` 之后重启宿主。

## 会看到什么

多数时候什么都看不到。压缩之后，Claude Code 和 Pi 会弹一条简短的提示，例如 `compacted 50% -> 8%`。压缩在排队或进行时，Claude Code 会显示状态；Pi 的底栏还会显示离安静线多远。dsh 没有底栏，提示写进它的日志。

| 命令 | 作用 |
| --- | --- |
| `/compact-wise` | 显示上下文大小和各条线 |
| `/compact-wise now` | 立即压缩，不问模型 |

P = 80k、窗口 1M token 时，`/compact-wise` 的输出大致是这样：

```text
132k / 1000k (13%)
floor 115k, quiet 150k, steer 210k, after a compaction 80k, host compacts at 967k
```

`steer` 就是提醒线。也可以直接叫模型压缩。上下文还低于下限时，能弹对话框的宿主会请你确认。

## 设置

全部可选。值无效时用默认值，并会提示（dsh 上只写进日志）。在 Claude Code 上，如果 settings 文件里的值类型不对，例如该写数字却写成 `"5"`，整个插件都不会加载；下面的 `configure` 命令会自动转换。改完重启宿主。

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | `false`：没有工具，不提问，不提醒 |
| `language` | 不设 | `en` 或 `zh`：插件自己的文字和对话的语言。不设时文字用英文，对话语言自动识别 |
| `quietCompact` | `true` | `false`：不私下提问，`compact_now` 和提醒照旧 |
| `quietAfterMin` | `3` | 一轮结束后几分钟才问 |
| `quietGainK` | 按价格 | 安静线比 P 高多少千 token |
| `steerGainK` | 按价格 | 提醒线比 P 高多少千 token |
| `releaseStopHooks` | `false` | 仅 Claude Code。`/goal` 之类的 Stop hook 不让一轮结束时，排队的压缩可以结束它。只在允许插件挂 Stop 的环境有效 |
| `dataDir` | 见[隐私](#隐私) | 仅 dsh 和 Pi |
| `strategy` | `summary` | 仅 Pi。`handoff`：`compact_now` 之后直接用交接单当摘要，不再请求模型写摘要 |
| `recall` | `true` | 仅 Pi。`compact_wise_recall` 工具，搜索会话的完整历史 |
| `status` | `true` | 仅 Pi。底栏 |

Claude Code 在 shell 里设，这里的值都写成字符串：

```sh
echo '{"language": "zh", "quietAfterMin": "5"}' | claude plugin configure compact-wise@compact-wise --values-stdin
```

dsh 写在 profile 的 `cordis.patch.yml`：

```yaml
- id: compact-wise
  config:
    quietAfterMin: 5
```

Pi 写在 `~/.pi/agent/settings.json`：

```json
{ "compact-wise": { "quietAfterMin": 5 } }
```

在 Claude Code 上，环境变量 `DISABLE_COMPACT=1` 也会关掉插件。

## 隐私

插件自己不联网，也不上报任何数据。私下提问和摘要都经由宿主，发给会话正在用的模型。

它留下的东西都在你的磁盘上：

| 宿主 | 目录 |
| --- | --- |
| Claude Code | `~/.claude/compact-wise` |
| dsh | `$DSH_HOME/compact-wise`，默认 `~/.dsh/compact-wise` |
| Pi | `<agent 目录>/compact-wise`，默认 `~/.pi/agent/compact-wise` |

Claude Code 上这个目录不跟随 `CLAUDE_CONFIG_DIR`：同一用户的所有配置目录共用 `~/.claude/compact-wise`，日志和学到的大小也在一起。

- `log.jsonl`：每个事件一个 JSON 对象，包括每次判断的理由和 token 用量、每次压缩前后的大小、每次失败。超过 2 MB 移到 `log.1.jsonl`。每种记录见 [LOG-FORMAT](./docs/zh-cn/LOG-FORMAT.md)。
- `handoff/`：交接单，里面有你的第一条消息和最近几条消息的原文，不会自动删除。
- `profile.json`：学到的大小，按项目路径存。
- Claude Code 上还有 `<会话 id>/intent.md`：会话的第一条消息。

想看它判断了什么、为什么，用 [jq](https://jqlang.org)：

```sh
jq -c 'select(.result | test("^(judge|quiet|queued|done)"))' ~/.claude/compact-wise/log.jsonl
```

## 限制

- 只在主会话里工作：终端、Orca 聊天、dsh 的 web 应用和 ACP 客户端、Pi 的 RPC 模式。子代理和一次性运行（`claude -p`、`dsh headless`、dsh SDK、Pi 的 print 和 JSON 模式）里不会压缩。dsh 在这些运行里仍会列出 `compact_now`，但调用会被拒绝。
- 插件看不到你在打字，所以安静压缩可能在你写消息时开始。消息会在压缩后得到回答。Pi 的 RPC 模式在压缩期间拒收消息，客户端要重发。
- dsh 的摘要器不接受指令。交接单和模型的备忘在压缩后交还给模型，影响不到摘要怎么写。
- dsh 没有底栏和对话框。模型填的 `user_requested` 标志会被直接采信，并记入日志。
- 有些网关和虚拟模型不报价格，名字插件也不认识，就按默认的线走。如果不合适，请自己设 `quietGainK` 和 `steerGainK`。
- 真实宿主里的检查只在 Windows 11 上跑过，而且大多用脚本模型，真实模型在每家宿主上只做过短测，多半是小模型。dsh 的终端应用里，按 Esc 停不下压缩。dsh 和 Pi 上的私下提问各跑过一次，阈值是调低的；默认阈值还没有用真实模型验证过。完整清单见[测试情况](./docs/zh-cn/TESTING.md)。

## 常见问题

什么时候压缩、压得不是时候怎么办、提问花多少钱、和宿主自带的压缩有什么区别，见[常见问题](./docs/zh-cn/FAQ.md)。

## 卸载

```sh
claude plugin uninstall compact-wise@compact-wise
claude plugin marketplace remove compact-wise
```

```sh
dsh plugin --profile <name> remove compact-wise
```

```sh
pi remove git:github.com/PettingFishV/compact-wise
```

在 dsh 上，如果往 `cordis.patch.yml` 加过 `compact-wise` 那一行，也要删掉。数据目录会留着，需要时自己删。

## 参与开发

最有用的是附上 `/compact-wise` 输出的问题报告。要改代码：

```sh
npm ci
npm run check        # 类型、版本、core 纯净、ASCII
npm test             # core、dsh、Pi；需要 Node 24 或更新
npm run test:claude  # Claude Code；需要 claude CLI
```

提交 PR 的规则见 [CONTRIBUTING](./CONTRIBUTING.md)，改动见 [CHANGELOG](./CHANGELOG.md)，两份都是英文。安全漏洞请按 [SECURITY](./SECURITY.md) 私下报告。

## 许可证

[MIT](./LICENSE-MIT) 或 [Apache-2.0](./LICENSE-APACHE)，任选其一。
