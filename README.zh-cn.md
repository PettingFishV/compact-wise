# Evercontext

一个压缩插件，支持三家编程 agent：[Claude Code](https://claude.com/claude-code)、DeepSeek Harness（dsh）和 [Pi](https://pi.dev)。

[English](./README.md) | 简体中文

会话一长，又贵又容易忘事。Evercontext 在模型认可的安静时刻压缩上下文；长任务做到一半时，模型可以调用 `compact_now` 并自己写交接单，压缩后自动接着干。

> **状态：0.1.0，未发布。** 在 Claude Code、dsh 和 Pi 上都能压缩。安装前先卸掉 [claude-code-self-compact](https://github.com/w21180239/claude-code-self-compact)、[dsh-self-compact](https://github.com/w21180239/dsh-self-compact) 或 [pi-self-compact](https://github.com/w21180239/pi-self-compact)：它们提供同名工具。

## 安装

| 宿主 | 命令 |
| --- | --- |
| Claude Code | `claude plugin marketplace add w21180239/evercontext`，再 `claude plugin install evercontext@evercontext` |
| dsh | `dsh plugin --profile <name> add github:w21180239/evercontext`，然后重启 dsh |
| Pi | `pi install git:github.com/w21180239/evercontext` |

三家加载的都是仓库根目录。没有构建步骤，没有运行时依赖。

## 日志

每行一个 JSON 对象：`ts`、`host`、`result`。

| 宿主 | 文件 |
| --- | --- |
| Claude Code | `~/.claude/evercontext/log.jsonl` |
| dsh | `$DSH_HOME/evercontext/log.jsonl`（默认 `~/.dsh`），或配置里的 `dataDir` |
| Pi | `<agent 目录>/evercontext/log.jsonl`（默认 `~/.pi/agent`） |

## 开发

```sh
npm ci
npm run check        # 类型、版本、core 纯净、ASCII
npm test             # core、dsh、Pi
npm run test:claude  # Claude Code，需要 claude CLI
```

架构和实测的宿主行为见 [docs/en/DESIGN.md](./docs/en/DESIGN.md)。

## 许可证

[MIT](./LICENSE-MIT) 或 [Apache-2.0](./LICENSE-APACHE)，任选其一。
