# Changelog

## 0.1.0 (unreleased)

- Repository skeleton: one package that installs on Claude Code, DeepSeek Harness and Pi. Each adapter writes one log line through `core/`.
- Shared core in `core/`: lines scaled by the model's cache-read price, learned post-compaction size, quiet compaction with a private question, `compact_now` with handoff and continuation, chat language detection, and one log format ([LOG-FORMAT.md](./LOG-FORMAT.md)).
- dsh and Pi adapters on the shared core. dsh is covered live in the web app and in ACP chats, Pi in RPC mode; both TUIs were driven by hand. What Orca sends (agent mail, automation runs, reminders, notes) does not count as typed on any host. A stop on Pi is recognised by the compaction's signal, and the dsh model hears of a compaction only once it is in the log. The command is `/evercontext`; Pi's recall tool is now `evercontext_recall` and its settings key `evercontext`.
- Changes from the three earlier plugins: a `compact_now` that finally fails resumes the task on every host; pending items and drafts are never cut; code, paths, logs and mail no longer decide the chat language; lines stay below a prompt-size price jump; an invalid setting keeps its default and is reported.
- Core interface: `step` and `toolResult` report, `lines` hands out what the model is owed. A compaction that never answers ends after 10 minutes.
- Live checks: `tests/live/install.js` installs the package on each host for real, `tests/live/probe.js` measures the host behaviour in `DESIGN.md`, and `tests/live/e2e.js` runs the dsh and Pi adapters in the installed hosts against a mock model.
- Claude Code adapter on the shared core: quiet compaction, `compact_now`, `/evercontext`, instructions for `/compact` and automatic compaction, Orca chats through `/compact` with a receipt, and an optional release of blocking Stop hooks (`releaseStopHooks`).
- Changes from the earlier Claude Code plugin: a failed `/compact` in an Orca chat is reported as a failure, a stop is recognised by the host's event instead of its error text, and agent mail and automation runs from Orca no longer count as the person's words, at the start of a message or after a banner.
- `node tests/live/claude.js` runs the Claude Code adapter end to end against the mock model, at a terminal and headless as in an Orca chat.
