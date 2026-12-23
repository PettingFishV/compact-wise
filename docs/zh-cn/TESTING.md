# 测试情况

这一页说的是 1.0.0-rc.2。

真实宿主里的检查在 Windows 11 上跑，版本是 Claude Code 2.1.357、dsh 0.3.0-rc.4 和 Pi 1.10.0，只在 Windows 上跑过。单元测试和契约测试在 Linux 和 macOS 上也跑。

真实宿主里的检查大多用脚本模型。真实模型只有几次短测：每家宿主各跑过一次 `compact_now` 和续接；私下提问跑过一次，在 Claude Code 上，98k token。

## 没有验证过的

- dsh 和 Pi 上用真实模型私下提问；任何一家在大上下文里用真实模型跑 `compact_now`。
- Claude Code 在终端里用真实模型的会话，以及由 Orca 自己启动的会话。两种都用脚本模型测过，后一种是设好 Orca 的环境变量来测的。
- dsh 的终端应用是社区包，按一次 Esc 没能停下正在进行的压缩。

各宿主实测的行为见 [DESIGN](./DESIGN.md#实测的宿主行为)。
