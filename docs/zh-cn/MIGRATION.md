# 迁移

从 claude-code-self-compact、dsh-self-compact 或 pi-self-compact 换到 CompactWise。如果装的是候选版，那时插件叫 evercontext，请直接看[从 evercontext（候选版）换过来](#从-evercontext候选版换过来)。

先卸旧的，再装新的。两个都在时，模型会看到两个 `compact_now`，也会有两套计时器。没有兼容代码：旧名字和旧设置键都不会读。不从 GitHub 而从本地克隆安装时，命令见 [README](../../README.zh-cn.md#从本地克隆安装)。

## 开始之前

1. 关掉这家宿主的所有会话。运行中的会话会一直用旧插件。
2. 复制一份将要改动的文件，方便退回：

| 宿主 | 文件 |
| --- | --- |
| Claude Code | `~/.claude` 里的 `settings.json`、`plugins/installed_plugins.json` 和 `plugins/known_marketplaces.json`。用了 `CLAUDE_CONFIG_DIR` 时，每个配置目录里的这几个文件都要复制。装在 project 范围的，还有那个项目里的 `.claude/settings.json` |
| dsh | `~/.dsh/profiles/<name>/` 里的 `package.json`、`pnpm-lock.yaml` 和 `cordis.patch.yml` |
| Pi | `~/.pi/agent/settings.json`，以及用到它的项目里的 `.pi/settings.json` |

旧数据目录留在原处。旧插件压缩过的会话里写着其中的交接单路径。

## 名字

| | 旧 | 新 |
| --- | --- | --- |
| Claude Code 插件 | `self-compact@claude-code-self-compact` | `compact-wise@compact-wise` |
| Claude Code 工具全名 | `mcp__self-compact__compact_now` | `mcp__compact-wise__compact_now` |
| dsh 包名 | `dsh-self-compact` | `compact-wise` |
| dsh 行 id | `self-compact` | `compact-wise` |
| Pi 设置键 | `selfCompact` | `compact-wise` |
| Pi 命令 | `/self-compact` | `/compact-wise`，Claude Code 和 dsh 现在也有 |
| Pi 回查工具 | `self_compact_recall` | `compact_wise_recall` |
| 交接单字段（Claude Code） | `next` | `next_step` |

权限规则、hook 或指令文件里写了旧工具名的，也要一起改。

## 数据目录

| 宿主 | 旧 | 新 |
| --- | --- | --- |
| Claude Code | `~/.claude/self-compact` | `~/.claude/compact-wise` |
| dsh | `~/.dsh/self-compact` | `$DSH_HOME/compact-wise`，默认 `~/.dsh/compact-wise` |
| Pi | `<agent 目录>/self-compact` | `<agent 目录>/compact-wise` |

值得复制的只有 `profile.json`，也就是学到的大小，格式没变。不复制也行，每个项目会重新学，压缩三次后开始采信自己的估计。日志不要复制，记录的名字不一样。只运行你装了的宿主那几行。设了 `DSH_HOME` 时，dsh 的目标目录是 `$DSH_HOME/compact-wise`。Claude Code 的目标目录不随 `CLAUDE_CONFIG_DIR` 变。

```sh
mkdir -p ~/.claude/compact-wise && cp ~/.claude/self-compact/profile.json ~/.claude/compact-wise/
mkdir -p ~/.dsh/compact-wise && cp ~/.dsh/self-compact/profile.json ~/.dsh/compact-wise/
mkdir -p ~/.pi/agent/compact-wise && cp ~/.pi/agent/self-compact/profile.json ~/.pi/agent/compact-wise/
```

PowerShell 的 `mkdir` 遇到已有目录会报错，后面的复制也就跳过了，所以改用：

```powershell
New-Item -ItemType Directory -Force ~/.claude/compact-wise, ~/.dsh/compact-wise, ~/.pi/agent/compact-wise | Out-Null
Copy-Item ~/.claude/self-compact/profile.json ~/.claude/compact-wise/
Copy-Item ~/.dsh/self-compact/profile.json ~/.dsh/compact-wise/
Copy-Item ~/.pi/agent/self-compact/profile.json ~/.pi/agent/compact-wise/
```

## Claude Code

```sh
claude plugin uninstall self-compact@claude-code-self-compact
claude plugin marketplace remove claude-code-self-compact
claude plugin marketplace add PettingFishV/compact-wise
claude plugin install compact-wise@compact-wise
```

卸载会删掉旧设置。到之前复制的 `settings.json` 里，从 `pluginConfigs` 找到原来的值，用新名字重新设一遍。这里的值都写成字符串：

```sh
echo '{"language": "zh"}' | claude plugin configure compact-wise@compact-wise --values-stdin
```

| 旧设置 | 新设置 |
| --- | --- |
| `silentCompact` | `quietCompact` |
| `language`（默认 `en`） | `language`，默认不设。现在它也指定对话语言，用英文对话时才保留 `en` |
| `quietGainK`（70）、`steerGainK`（130） | 同名。不设时是 70 和 130，再按模型的缓存价格缩放。自己设的值不缩放 |
| `quietAfterMin` | 不变。最小 1 分钟的限制没有了，大于 0 即可 |
| `enabled`、`releaseStopHooks` | 不变 |

旧插件可能同时装在 user 和 project 两个范围，`claude plugin list` 会各列一条，并写明范围。上面第一条命令只卸 user 范围的，另一个要到它的项目里卸：`claude plugin uninstall self-compact@claude-code-self-compact --scope project`。

有多个配置目录时，把 `CLAUDE_CONFIG_DIR` 依次设为每一个，重复以上全部步骤，包括设置。如果这些目录通过链接共用一个 `plugins` 目录，第二次卸载会报 “not found in installed plugins”。这时手动编辑那个 `settings.json`，从 `enabledPlugins`、`extraKnownMarketplaces` 和 `pluginConfigs` 里删掉旧插件的条目，再接着运行安装 CompactWise 的两条命令。

## dsh

CompactWise 需要 dsh 0.3.0-alpha.1 或更新，`dsh plugin` 需要 `PATH` 里有 pnpm。dsh-self-compact 在 0.2.2 上也能用。

```sh
dsh plugin --profile <name> remove dsh-self-compact
dsh plugin --profile <name> add github:PettingFishV/compact-wise
```

每个 profile 都做一遍。把 `cordis.patch.yml` 里的 `id: self-compact` 改成 `id: compact-wise`，然后重启 dsh。行 id 没改的话，里面的设置不会生效。

| 旧设置 | 新设置 |
| --- | --- |
| `quietGainK`（140）、`steerGainK`（250） | 同名。不设时是 70 和 130，再按模型的缓存价格缩放，在 DeepSeek Flash 上是 105 和 195。想保留旧的线，就设成 140 和 250 |
| `language` | 不变，现在也指定对话语言 |
| `enabled`、`quietCompact`、`quietAfterMin`、`dataDir` | 不变。分钟数和增量不再接受 `0` |
| `continuation`、`debounceMs`、`retryDelayMs`、`maxRetries`、`idlePollMs`、`maxIdlePolls`、`maxIdleWaitMs` | 已取消，写了也会被忽略 |

无效的值不再让插件起不来：改用默认值，日志里有一行 `config-invalid`。在 headless 和 SDK 运行里，`compact_now` 仍会列出，但调用会被拒绝。

## Pi

```sh
pi remove <旧来源>
pi install git:github.com/PettingFishV/compact-wise
```

`pi list` 会显示旧来源。如果它列在某个项目下，就在那个项目里运行 `pi remove -l --approve <旧来源>`。把 `settings.json` 里的 `selfCompact` 改名为 `compact-wise`。里面各个键的名字、含义和默认值都不变，只有 `language` 现在也指定对话语言。然后重启 Pi。

上下文还小时要求压缩，现在会弹对话框确认。旧插件是核对你消息里的措辞。

## 检查

1. 宿主只列出新插件：`claude plugin list`、`dsh plugin --profile <name> list`、`pi list`。
2. 开一个新会话，`/compact-wise` 能显示各条线，模型说得出恰好一个 `compact_now`。
3. 新目录的 `log.jsonl` 有 `loaded` 行，旧日志不再增长。

## 退回

关掉所有会话，按 [README](../../README.zh-cn.md#卸载) 卸载 CompactWise，把每个配置目录和 profile 里复制过的文件恢复原样，然后：

| 宿主 | 命令 |
| --- | --- |
| Claude Code | `claude plugin marketplace add PettingFishV/claude-code-self-compact`，再 `claude plugin install self-compact@claude-code-self-compact` |
| dsh | `dsh plugin --profile <name> install`，按恢复后的 `package.json` 安装 |
| Pi | `pi list` 会显示恢复后的来源。如果是本地路径，到这里就完成了；否则运行 `pi install <该来源>`。换成别的来源会装上第二份，Pi 会启动失败 |

旧数据目录没有动过，旧插件会从停下的地方继续。

## 从 evercontext（候选版）换过来

CompactWise 1.0.0 就是原来的 evercontext，到 1.0.0-rc.2 为止都用那个名字。设置和文件格式都没变，换的是名字，旧名字不会读。先卸掉 evercontext：两个插件都不检查对方，同时装着会有两套计时器，也都会提供 `compact_now`。

1. 关掉这家宿主的所有会话，并按[开始之前](#开始之前)复制文件。
2. 卸载旧插件：

| 宿主 | 命令 |
| --- | --- |
| Claude Code | `claude plugin uninstall evercontext@evercontext`，再 `claude plugin marketplace remove evercontext` |
| dsh | `dsh plugin --profile <name> remove evercontext`，每个 profile 都做 |
| Pi | `pi remove <来源>`，来源见 `pi list` |

3. 复制学到的大小和交接单。只运行你装了的宿主那几行。还不存在的文件会报错，其余照常复制：

```sh
mkdir -p ~/.claude/compact-wise && cp -r ~/.claude/evercontext/profile.json ~/.claude/evercontext/handoff ~/.claude/compact-wise/
mkdir -p ~/.dsh/compact-wise && cp -r ~/.dsh/evercontext/profile.json ~/.dsh/evercontext/handoff ~/.dsh/compact-wise/
mkdir -p ~/.pi/agent/compact-wise && cp -r ~/.pi/agent/evercontext/profile.json ~/.pi/agent/evercontext/handoff ~/.pi/agent/compact-wise/
```
PowerShell：

```powershell
New-Item -ItemType Directory -Force ~/.claude/compact-wise, ~/.dsh/compact-wise, ~/.pi/agent/compact-wise | Out-Null
Copy-Item -Recurse ~/.claude/evercontext/profile.json, ~/.claude/evercontext/handoff ~/.claude/compact-wise/
Copy-Item -Recurse ~/.dsh/evercontext/profile.json, ~/.dsh/evercontext/handoff ~/.dsh/compact-wise/
Copy-Item -Recurse ~/.pi/agent/evercontext/profile.json, ~/.pi/agent/evercontext/handoff ~/.pi/agent/compact-wise/
```
4. 按上面对应宿主的命令安装 CompactWise。
5. 把设置搬过来，键和值都不变：

| 宿主 | 设置 |
| --- | --- |
| Claude Code | 卸载会删掉设置。到之前复制的 `settings.json` 里，从 `pluginConfigs` 找到原来的值，用 `claude plugin configure compact-wise@compact-wise --values-stdin` 重新设 |
| dsh | 把 `cordis.patch.yml` 里的 `id: evercontext` 改成 `id: compact-wise` |
| Pi | 把 `settings.json` 里的键 `evercontext` 改名为 `compact-wise` |

命令现在是 `/compact-wise`，Claude Code 的工具是 `mcp__compact-wise__compact_now`，Pi 的回查工具是 `compact_wise_recall`。还要恢复以前的会话时，先留着旧数据目录，那些会话里写着其中的交接单路径。最后按[检查](#检查)核对一遍。
