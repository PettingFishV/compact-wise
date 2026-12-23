# 迁移

从 claude-code-self-compact、dsh-self-compact 或 pi-self-compact 换到 Evercontext。

先卸旧的，再装新的。两个都在时，模型会看到两个 `compact_now`，也会有两套计时器。没有兼容代码：旧名字和旧设置键都不会读。

## 开始之前

1. 关掉这家宿主的所有会话。运行中的会话会一直用旧插件。
2. 复制一份将要改动的文件，方便退回：

| 宿主 | 文件 |
| --- | --- |
| Claude Code | `~/.claude/settings.json`、`~/.claude/plugins/*.json`。设了 `CLAUDE_CONFIG_DIR` 时，是那个目录里的同名文件 |
| dsh | `~/.dsh/profiles/<name>/` 里的 `package.json`、lockfile 和 `cordis.patch.yml` |
| Pi | `~/.pi/agent/settings.json`，以及用到它的项目里的 `.pi/settings.json` |

旧数据目录留在原处。旧插件压缩过的会话里写着其中的交接单路径。

## 名字

| | 旧 | 新 |
| --- | --- | --- |
| Claude Code 插件 | `self-compact@claude-code-self-compact` | `evercontext@evercontext` |
| Claude Code 工具全名 | `mcp__self-compact__compact_now` | `mcp__evercontext__compact_now` |
| dsh 包名 | `dsh-self-compact` | `evercontext` |
| dsh 行 id | `self-compact` | `evercontext` |
| Pi 设置键 | `selfCompact` | `evercontext` |
| Pi 命令 | `/self-compact` | `/evercontext`，Claude Code 和 dsh 现在也有 |
| Pi 回查工具 | `self_compact_recall` | `evercontext_recall` |
| 交接单字段（Claude Code） | `next` | `next_step` |

权限规则、hook 或指令文件里写了旧工具名的，也要一起改。

## 数据目录

| 宿主 | 旧 | 新 |
| --- | --- | --- |
| Claude Code | `~/.claude/self-compact` | `~/.claude/evercontext` |
| dsh | `~/.dsh/self-compact` | `$DSH_HOME/evercontext`，默认 `~/.dsh/evercontext` |
| Pi | `<agent 目录>/self-compact` | `<agent 目录>/evercontext` |

值得复制的只有 `profile.json`，也就是学到的大小，格式没变。不复制也行，每个项目会重新学，压缩三次后开始采信自己的估计。日志不要复制，记录的名字不一样。

```sh
mkdir -p ~/.claude/evercontext && cp ~/.claude/self-compact/profile.json ~/.claude/evercontext/
mkdir -p ~/.dsh/evercontext && cp ~/.dsh/self-compact/profile.json ~/.dsh/evercontext/
mkdir -p ~/.pi/agent/evercontext && cp ~/.pi/agent/self-compact/profile.json ~/.pi/agent/evercontext/
```

## Claude Code

```sh
claude plugin uninstall self-compact@claude-code-self-compact
claude plugin marketplace remove claude-code-self-compact
claude plugin marketplace add w21180239/evercontext
claude plugin install evercontext@evercontext
```

| 旧设置 | 新设置 |
| --- | --- |
| `silentCompact` | `quietCompact` |
| `language`（默认 `en`） | `language`，默认不设。现在它也指定对话语言，用英文对话时才保留 `en` |
| `quietGainK`（70）、`steerGainK`（130） | 同名。不设时是 70 和 130，再按模型的缓存价格缩放。自己设的值不缩放 |
| `quietAfterMin` | 不变。最小 1 分钟的限制没有了，大于 0 即可 |
| `enabled`、`releaseStopHooks` | 不变 |

装在 project 范围的插件，要在那个项目里卸载：`claude plugin uninstall self-compact@claude-code-self-compact --scope project`。有多个配置目录时，把 `CLAUDE_CONFIG_DIR` 依次设为每一个，重复以上步骤。

## dsh

Evercontext 需要 dsh 0.3.0-alpha.1 或更新。dsh-self-compact 在 0.2.2 上也能用。

```sh
dsh plugin --profile <name> remove dsh-self-compact
dsh plugin --profile <name> add github:w21180239/evercontext
```

每个 profile 都做一遍。把 `cordis.patch.yml` 里的 `id: self-compact` 改成 `id: evercontext`，然后重启 dsh。

| 旧设置 | 新设置 |
| --- | --- |
| `quietGainK`（140）、`steerGainK`（250） | 同名。不设时是 70 和 130，再按模型的缓存价格缩放，在 DeepSeek Flash 上是 105 和 195。想保留旧的线，就设成 140 和 250 |
| `language` | 不变，现在也指定对话语言 |
| `enabled`、`quietCompact`、`quietAfterMin`、`dataDir` | 不变。分钟数和增量不再接受 `0` |
| `continuation`、`debounceMs`、`retryDelayMs`、`maxRetries`、`idlePollMs`、`maxIdlePolls`、`maxIdleWaitMs` | 已取消，写了也会被忽略 |

无效的值不再让插件起不来：改用默认值，日志里有一行 `config-invalid`。headless 和 SDK 运行里不再有 `compact_now`。

## Pi

```sh
pi remove <旧来源>
pi install git:github.com/w21180239/evercontext
```

`pi list` 会显示旧来源。把 `settings.json` 里的 `selfCompact` 改名为 `evercontext`。里面各个键的名字、含义和默认值都不变，只有 `language` 现在也指定对话语言。然后重启 Pi。

上下文还小时要求压缩，现在会弹对话框确认。旧插件是核对你消息里的措辞。

## 检查

1. 宿主只列出新插件：`claude plugin list`、`dsh plugin --profile <name> list`、`pi list`。
2. 开一个新会话，`/evercontext` 能显示各条线，模型说得出恰好一个 `compact_now`。
3. 新目录的 `log.jsonl` 有 `loaded` 行，旧日志不再增长。

## 退回

关掉所有会话，按 [README](../../README.zh-cn.md#卸载) 卸载 Evercontext，恢复之前复制的文件，再装回旧插件：

| 宿主 | 命令 |
| --- | --- |
| Claude Code | `claude plugin marketplace add w21180239/claude-code-self-compact`，再 `claude plugin install self-compact@claude-code-self-compact` |
| dsh | `dsh plugin --profile <name> add github:w21180239/dsh-self-compact` |
| Pi | `pi install git:github.com/w21180239/pi-self-compact` |

旧数据目录没有动过，旧插件会从停下的地方继续。
