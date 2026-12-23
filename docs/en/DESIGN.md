# Design

## Shape

The repository root is the package for all three hosts. JavaScript with JSDoc types, no build step, no runtime dependencies.

| Part | Role |
| --- | --- |
| `core/` | Host-neutral logic. No `node:` imports and no host globals, because it also runs in Claude Code's mod runtime. `npm run check` enforces this |
| `core/types.d.ts` | The contracts: `Host` and `Session` are what an adapter gives core, `SessionControl` is what it gets back |
| `hosts/claude/` | Claude Code mod, loaded through `.claude-plugin/plugin.json` and `hooks/hooks.json` |
| `hosts/dsh/` | dsh plugin and its bundle patch, loaded through `exports` and `dsh.bundle` in `package.json` |
| `hosts/pi/` | Pi extension, loaded through `pi.extensions` in `package.json` |
| `hosts/node-files.js` | File access shared by dsh and Pi |

Version 0.1.0 contains the log only. `SessionControl` and most of `Host` and `Session` have no implementation yet.

## Measured host behaviour

Measured on 2026-12-23, Windows 11, with Claude Code 2.1.356, dsh 0.3.0-rc.4 and Pi 1.10.0, all against a local mock model. Run it again after a host upgrade:

```sh
node tests/live/install.js   # real install from GitHub into throwaway profiles
node tests/live/probe.js     # the table below
```

Both take `claude`, `dsh` or `pi` as arguments, need the host CLIs on PATH, and are not part of CI. `install.js` passes or fails; `probe.js` prints measurements to compare with this page.

| Question | Answer | Consequence |
| --- | --- | --- |
| Does the root install as a package? | Yes on all three: marketplace install, `dsh plugin add github:`, `pi install git:`. Each loads its adapter and logs through `core/` | The layout stands |
| Does Pi take tool parameters as plain JSON Schema? | Yes. The schema reaches the model unchanged. Arguments are coerced (`"3"` to `3`, `null` in an optional field dropped), then validated; the model gets the validation errors and `execute` is not called | One schema in core, no `typebox` |
| Can `$.model.fork` be aborted? | Yes, with `{ signal }`. It resolves `{ isAnswered: false, reason: 'aborted' }` within about 20 ms and closes the HTTP request. With a signal that is already aborted it sends nothing | `Session.ask` takes an `AbortSignal` on every host |
| Does `$.model.fork` return usage? | Yes when it answers: `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens`. An aborted fork reports zeros even when the API had already sent its input usage | Log the usage of answered questions. The cost of an aborted one is unknown, not zero |
| Is `$.fs.rename` atomic? | For readers, yes: 0 torn or missing reads in more than 5,000, against 118 torn of 216 with a plain `$.fs.write`. On Windows it fails with `EPERM` while another process has the target open (34 of 150 under a constant reader, 0 of 150 without one) and leaves the target whole. Retries of 10, 20, 30 ms were enough | `Files.write` is write to a temporary file, then rename with retries |
| How does dsh signal Esc? | `session/event` delivers `turn/end` with `reason: { kind: 'aborted', reason: { kind: 'user' } }`. `agent/status` only says `idle`, as after any turn | The dsh adapter takes `turnEnd({ aborted })` from `turn/end`, not from `agent/status` |
| Do dsh's own packages resolve from an installed plugin? | Yes: `@deepseek-ai/dsh-llm` and `@deepseek-ai/dsh-compaction` import although pnpm does not install them in the profile | They stay optional peer dependencies |

Limits of these measurements:

- The dsh probe makes the call the web client's stop request ends in, `agent.cancel({ kind: 'user' }, { keepInbox: true })`. It does not press the key; the web client binds stop to Esc Esc.
- A dsh turn can also be aborted by `parent`, `hook` or `disposed`. Those causes are in dsh's source and were not triggered.
- Cache reads come from the mock. That a fork reads the real prompt cache is not measured here.
- Temporary file and rename protects readers. It does not stop two writers from losing each other's change; `Files.update` needs `ifVersion` on Claude Code for that, and there a reader can see a partial file.

## Earlier plugins

Evercontext replaces three separate plugins. The Pi plugin's history is here as the tag `history/pi`. The histories of the Claude Code and dsh plugins were not brought over, because their commit metadata contains personal data; they remain in their own repositories.
