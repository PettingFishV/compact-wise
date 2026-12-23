# 常见问题

## 时机

### 什么时候压缩？

有两种情况。一轮结束 3 分钟后，如果上下文过了安静线，插件就私下问模型，模型说合适才压缩。长的一轮进行中，模型自己调用 `compact_now`：过了下限它可以主动调用，过了提醒线插件会用一行话提醒它。这种压缩等那一轮结束才开始。各条线的大小见 [README](../../README.zh-cn.md#工作原理)，输入 `/compact-wise` 能看到当前会话的数值。

### 一直没压缩，是不是坏了？

输入 `/compact-wise`。上下文还没到安静线，就还不用压。已经过了线，就看 `log.jsonl` 里最近几条 `judge:` 记录，`judge:wait` 那条写着模型的理由。模型说等等之后，上下文再涨 10k token 才会再问。子代理和 `claude -p` 这类一次性运行不管。

### 压得不是时候怎么办？

压缩不能撤销，但压缩前的原文还在磁盘上，模型也知道去哪里查。直接点名要那个细节，例如“去 transcript 里找迁移时的那条报错”。Pi 上由 `compact_wise_recall` 工具来查。`compact_now` 之后还有交接单可以看。

如果经常这样，把 `quietGainK` 和 `steerGainK` 调高，或把 `quietCompact` 设为 `false`，只留下模型写好交接单才做的压缩。也欢迎提 issue，附上 `judge:compact` 那条记录，其中的 `reason` 写着模型为什么同意，有助于改进提问。

### 会不会在我打字时压缩？

会，插件看不到你在打字。消息会在压缩后得到回答。Pi 的 RPC 模式在压缩期间拒收消息，客户端要重发。如果消息到的时候私下提问还没有结果，这次提问就取消。

### 能不能现在就压缩？

输入 `/compact-wise now`，或直接叫模型压缩。命令压缩时没有交接单。叫模型压缩时，它会写交接单，压完接着做下一步。

## 关闭

### 怎么关掉？

把 `enabled` 设为 `false`，然后重启宿主。这样没有工具，不提问，也不提醒。只想关掉私下提问，就把 `quietCompact` 设为 `false`。在 Claude Code 上，环境变量 `DISABLE_COMPACT=1` 也会关掉插件。各宿主的设置方法见[设置](../../README.zh-cn.md#设置)，卸载见[卸载](../../README.zh-cn.md#卸载)。

## 费用和数据

### 私下提问要花多少钱？

一次请求：读一遍当前上下文（缓存还热时从缓存读），再写一个简短的回答。缓存已经过期时，这些 token 按更高的价格计费。模型说等等之后，上下文再涨 10k token 才会问下一次。

每次提问的 token 用量按宿主报告的数字记在日志里。用 [jq](https://jqlang.org) 查：

```sh
jq -c 'select(.result | startswith("judge")) | {result, tokens, cost, reason}' ~/.claude/compact-wise/log.jsonl
```

被打断的提问，`cost` 记为 `"unknown"`，因为宿主没有给出可用的数字。

### 能省多少？

这个版本没有测过。已知的部分和一个旧插件的模拟，见[各条线与价格](./LINES.md#能省多少)。

### 它发送什么，发到哪里？

插件自己不联网，也不上报任何数据。私下提问和摘要都是宿主发出的请求，发给会话正在用的模型。日志和交接单留在你的磁盘上。

### 交接单在哪里？

在数据目录的 `handoff/` 里，压缩后模型收到的那条消息里有文件路径。数据目录是：

- Claude Code：`~/.claude/compact-wise`，设了 `CLAUDE_CONFIG_DIR` 也一样
- dsh：`$DSH_HOME/compact-wise`，默认 `~/.dsh/compact-wise`
- Pi：`<agent 目录>/compact-wise`，默认 `~/.pi/agent/compact-wise`

只有 `compact_now` 会写交接单，安静压缩没有。安静压缩时，模型回答里的备忘交给摘要器；在 dsh 上则在压缩后交还给模型。交接单里有你的消息原文，也不会自动删除，分享之前先看一遍。

## 和宿主自带的压缩比

### 和宿主自己的压缩有什么区别？

宿主在窗口快满时压缩，不管工作做到哪里。CompactWise 压得更早，先问模型时机合不合适，长任务里还让模型先写交接单。摘要仍由宿主来做。例外是 Pi 的 `strategy` 设为 `handoff` 时：`compact_now` 之后，交接单就是摘要。

### 宿主自己的压缩还在吗？

在，始终开着。窗口小的时候它可能先压。这时在 Claude Code 上，插件会给摘要加上自己的指令，除非你在 `/compact` 后面写了指令。

### 每个模型的线都一样吗？

不一样。线随缓存读的价格移动，并且低于涨价点，表格见[各条线与价格](./LINES.md)。如果网关不报价格，插件也不认识模型的名字，请自己设 `quietGainK` 和 `steerGainK`。

## 从旧插件迁移

### 我在用 evercontext、claude-code-self-compact、dsh-self-compact 或 pi-self-compact，怎么换？

先卸掉旧插件。两个都装着，模型会看到两个 `compact_now`，还有两个计时器在跑。旧的名字和设置键不会被读取，要用新的名字重新设置。各宿主的步骤和退回的办法见[迁移说明](./MIGRATION.md)。

### 旧插件学到的数据会丢吗？

把 `profile.json` 复制过去就不会丢，格式是一样的。不复制的话，每个项目重新学，压缩三次之后才采信自己的估计。
