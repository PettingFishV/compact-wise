# CompactWise: instructions for coding agents

CompactWise is one plugin for Claude Code, DeepSeek Harness (dsh) and Pi. It compacts by itself at the right moment, which the model picks, and saves tokens. Plain JavaScript with JSDoc types, no build step, no runtime dependencies. User docs: [README.md](./README.md). Internals and measured host behaviour: [docs/en/DESIGN.md](./docs/en/DESIGN.md).

## Layout

- `core/`: every decision. Pure: it imports only its own files and gets time, files and the session from the host. `controller.js` is the state machine, `lines.js` the sizes and prices, `strings.js` every text a person or a model reads, in English and Chinese.
- `hosts/claude/`, `hosts/dsh/`, `hosts/pi/`: one adapter per host. `hosts/hosts.d.ts` and `core/types.d.ts` hold the types.
- `tests/core`, `tests/hosts`, `tests/scripts`: unit tests. `tests/contract`: whole conversations against the real adapters with a stubbed host. `tests/live`: checks in real hosts, run by hand.
- `scripts/check.js`: the repository rules that no type checker covers.
- `docs/en` and `docs/zh-cn`: the same pages in two languages. `repo-assets/`: logo, figure and social preview, left out of the npm package.

## Commands

```sh
npm ci
npm run check             # types, versions, core purity, ASCII
npm test                  # core, dsh and Pi; Node 24 or later
npm run test:claude       # Claude Code; needs the claude CLI
node tests/mutate.js      # after a change in core/ or its tests
node tests/mutate-claude.js  # the same for the Claude Code adapter; needs the claude CLI
```

## Rules

- **Core stays pure.** No `node:` modules, no globals such as `process` or `setTimeout`, no `Date.now`. It also runs in Claude Code's plugin runtime, which has none of them.
- **Texts live in `core/strings.js`**, both languages together. All other code is ASCII.
- **Tool texts are constant.** Nothing in them may change with the session: a changed tool rewrites the cached prefix.
- **No network calls and no telemetry.** Model requests go through the host.
- **A failure must not stop the task.** A `compact_now` that fails resumes the work, and every failure gets a log row.
- **Tests come with behaviour changes.** Break the code once and see the test fail, then restore it.
- **Docs change with the code, in both languages.** Settings are in both READMEs, log rows in `LOG-FORMAT.md`, prices in `LINES.md`. State only what was measured, and keep `TESTING.md` true.
- **No private data** in fixtures, logs, screenshots or examples: no real paths, session text or email addresses.
- **English** for code, comments, commit messages and pull requests. Comments are short and say why.

## Commits

Conventional commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `ci:`), one topic each. Pull requests are merged by rebase, so every commit lands on `main` as it is. Do not bump the version in a feature or fix: see [CONTRIBUTING.md](./CONTRIBUTING.md#releases).
