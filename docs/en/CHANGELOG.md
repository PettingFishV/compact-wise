# Changelog

## 0.1.0 (unreleased)

- Repository skeleton: one package that installs on Claude Code, DeepSeek Harness and Pi. Each adapter writes one log line through `core/`.
- Shared core in `core/`: lines scaled by the model's cache-read price, learned post-compaction size, quiet compaction with a private question, `compact_now` with handoff and continuation, chat language detection, and one log format ([LOG-FORMAT.md](./LOG-FORMAT.md)). The adapters do not use it yet.
- Changes from the three earlier plugins: a `compact_now` that finally fails resumes the task on every host; pending items and drafts are never cut; code, paths, logs and mail no longer decide the chat language; lines stay below a prompt-size price jump; an invalid setting keeps its default and is reported.
- Core interface: `step` and `toolResult` report, `lines` hands out what the model is owed. A compaction that never answers ends after 10 minutes.
- Live checks: `tests/live/install.js` installs the package on each host for real, `tests/live/probe.js` measures the host behaviour in `DESIGN.md`.
