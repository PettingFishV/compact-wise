# Design

## Shape

The repository root is the package for all three hosts. JavaScript with JSDoc types, no build step, no runtime dependencies.

| Part | Role |
| --- | --- |
| `core/` | Host-neutral logic. No `node:` imports and no host globals, because it also runs in Claude Code's mod runtime. `npm run check` enforces this |
| `core/controller.js` | The state machine: takes host events, decides, and calls the host back through `Session` |
| `core/types.d.ts` | The contracts: `Host` and `Session` are what an adapter gives core, `SessionControl` is what it gets back |
| `hosts/claude/` | Claude Code mod, loaded through `.claude-plugin/plugin.json` and `hooks/hooks.json` |
| `hosts/dsh/` | dsh plugin and its bundle patch, loaded through `exports` and `dsh.bundle` in `package.json` |
| `hosts/pi/` | Pi extension, loaded through `pi.extensions` in `package.json` |
| `hosts/node-files.js` | File access shared by dsh and Pi |

Core is complete. The adapters still only write a log line; they do not use the controller yet.

## Decisions in core

P is the size of the context right after a compaction. Every line is a gain above it.

| Topic | Behaviour |
| --- | --- |
| Lines | Floor P + 35k, quiet P + 70k, steer P + 130k. The last two are scaled by `clamp(sqrt(0.05 / ratio), 0.5, 1.5)`, ratio = cache-read price / input price. A configured gain is not scaled |
| Price | The host's price, then the one table in `core/lines.js` (it carries its source and date), then scale 1 |
| Caps | Quiet and steer stay under 0.8 of the smaller of the host's limit and the model's price jump, and never go below P + 25k. The jump comes from the table even when the host gives a price, because hosts do not report it. It also caps configured gains |
| Learning P | EWMA 0.3, outliers 0.1, three outliers on one side start over. Order: this session, the project after 3 samples, all projects after 3 samples, a guess. The guess is the head of the prompt where the host can read it, else the first request of a new conversation up to 150k |
| Quiet compaction | 3 minutes after a turn the model is asked in private. WAIT, or an answer without a verdict, is asked again after 10k more. The question ends after 120 seconds or at any activity. A context that falls below the line, because the host pruned it, may be asked about again. One retry after 30 seconds; a failure that cannot be retried counts as WAIT |
| Cost of the question | Usage that is missing or all zero is logged as `unknown`: an aborted question reports zeros although its input was sent |
| `compact_now` | Runs 1.5 seconds after the turn, 5 retries 2 seconds apart. A turn that takes the idle phase costs no retry. A second call replaces the first. More than 3 other tool calls make it stale |
| Final failure | The next step and the handoff path are submitted, so the task goes on. If the person has spoken, the failure is only a note. If the person aborted, nothing is submitted |
| No answer | A compaction that has not ended after 10 minutes is aborted and counts as a final failure. If it lands later, the host's event reports it |
| A person writes meanwhile | Between turns, or while it compacts: their message opens a turn, so nothing is submitted. Into the running turn: that turn ends as usual, so the work resumes, and the text says that their message has priority |
| Resuming fails | When the host refuses the prompt, the person is told, and the same text goes with their next prompt |
| Another compaction came first | Known from the host's event, never from the size: hosts also prune tool results. Also when it made ours fail. The task resumes from the handoff |
| Below the floor | Refused. With `user_requested` a dialog decides where there is one; elsewhere the flag is trusted and logged as `early` |
| Required fields | `node` and `next_step` only, in the schema too. Pi checks the schema before core sees the call, so marking more fields required would refuse calls that core accepts. The description asks for the rest |
| Trimming | Summary instructions aim at 8,000 characters. Cut in order: done, oldest user messages, dropped threads, lessons, original request, decisions, artifacts. Standing orders, pending items, the next step and the language rules are never cut, so they alone may exceed the cap |
| Disabled | No tool is declared, so its description costs nothing |

### Chat language

`compact_now` wins, then the configured language, then detection. When detection is unsure, no text names a chat language.

- Only prose counts. `[Image #1]` placeholders, code, paths, URLs, commands, logs, quotes, JSON, tagged blocks and `[bracketed]` system lines are removed first, then identifiers.
- A line with Chinese characters is Chinese if they are at least as many as the English words, or if it has no English function word. A line is English only with function words. Kana, Hangul, accented Latin and other scripts are neither, but an accented name or a sign such as the multiplication sign does not stop a Chinese line from being Chinese.
- Lines of one message must agree. Over the last 20 messages plus the first, any Chinese character is enough to rule out English, because English also arrives as mail and reminders that a host cannot always tell from typing. Chinese needs at least as many votes as English.
- A detected language is worked out again at every compaction, and is dropped until then once the person writes another one.

A session whose only messages are unmarked English mail still counts as English. Adapters must remove such text from `userTexts` where the host lets them; setting `language` avoids the question.

### Interface changes

Differences from the approved proposal, each with its reason:

| Change | Reason |
| --- | --- |
| `createController` takes the result of `resolveConfig`, not the config | Core reports invalid settings once, for all hosts |
| `caps.confirm` removed | `Session.confirm` is optional and says the same per session: an Orca chat on Claude Code has no dialog |
| `caps.exactAfter` added | Only dsh can measure the next request right after a compaction |
| `caps.toolResultChars` added | Only Pi's summarizer cuts tool results, and the private question has to say so |
| `Session.head` added | Pi can estimate P from its prompt before anything is measured |
| `Usage.model` added | The ratio table and the price jumps need it |
| `Usage.messages` added | Tells the first request of a new conversation from a resumed one |
| `price.output` removed | Nothing uses it |
| `CompactResult`: `before` removed, `unconfirmed` added | Core knows the size before. An Orca chat can compact without a receipt, and the next request then must not be learned as P if it is still large |
| `Session.status` always gets a view with its text; `idle` added | The texts are shared, and Pi's footer needs the distance to the quiet line |
| `Session.userTexts().recent` reaches as far back as the host can | Language detection has to see past a run of mail |
| `step` and `toolResult` return nothing; `lines` added | A steer line is found when a request ends but is delivered with a later tool result, and by then `compact_now` may be queued. dsh can only deliver at the next step, and Claude Code only on a text result, so taking the lines is a call of its own |
| `Files.append` takes the size at which to rotate | Rotation is one rule, and only the adapter can see the file size |
| `Files.write` and `update` name the Windows retries | Measured below |

### Tests

`tests/core/` runs against a fake host and a fake clock. `node tests/mutate.js` breaks core in one place at a time, on copies, and fails if a change goes unnoticed or a core test never fails.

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
