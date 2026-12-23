# Changelog

## 0.1.0 (unreleased)

- Repository skeleton: one package that installs on Claude Code, DeepSeek Harness and Pi. Each adapter writes one log line through `core/`.
- Live checks: `tests/live/install.js` installs the package on each host for real, `tests/live/probe.js` measures the host behaviour in `DESIGN.md`.
