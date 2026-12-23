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

Core and the Claude Code adapter are complete. The dsh and Pi adapters still only write a log line; they do not use the controller yet.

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

Whole conversations are one table of contract scenarios, run against the real adapter and core with only the host stubbed. `tests/hosts/claude.test.ts` holds what only the Claude Code adapter does. `node tests/mutate-claude.js [text]` breaks that adapter the same way as core; it needs the `claude` CLI.

## Claude Code adapter

| Topic | Behaviour |
| --- | --- |
| Compacting | At a terminal `$.session.compact`. In an Orca chat, which runs the session headless, the `/compact` command |
| Receipt in an Orca chat | The result or error the adapter's own `session.compact` hook saw; else one more summary message; else a context smaller by more than 25k tokens; else the compaction is logged as `unconfirmed` |
| Stopped by a person | `session.stop` with `source: 'user'` while our compaction runs. No error text is matched for it |
| Who opened a turn | The origin of the prompt. A prompt typed into a running turn is remembered by its text, because it may open a turn of its own later |
| `userTexts` | Only what a person typed: what Orca sends (agent mail, automation runs, notes about its own files), hook context, reminders, pasted blocks, command output, summaries and prompts submitted by plugins are removed. Of a slash command the arguments stay when they are more than one word, as in `/goal fix the build` |
| New conversation | Told by the length of `$.session.messages()` at the first request |
| `compact_now` and `/evercontext` | Registered at a terminal and in an Orca chat. Elsewhere nobody could answer, so they would only cost tokens |
| `/evercontext now` | Answers at once and compacts a second later, because a compaction inside the command's own turn would wait for itself. The outcome is a toast |
| Stop hooks | With `releaseStopHooks: true` a Stop hook that blocks is overruled while a compaction is queued. After a forced end that did not compact, the next end has to come by itself. Off by default |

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

### Claude Code during a compaction

Measured on 2026-12-23, Windows 11, Claude Code 2.1.357, local mock model, at a terminal and in a headless session with Orca's environment variables:

```sh
npm install --no-save node-pty        # the terminal half needs it
node tests/live/claude.js             # all scenarios, one host process at a time
LIVE_EVENTS=1 node tests/live/claude.js quiet   # one group, with the events the host raised
```

| Question | Answer | Consequence |
| --- | --- | --- |
| In what order do events come? | `prompt.submit`, `turn.start`, `turn.step`, `classic.Stop`, `turn.complete`, `session.compact`, then `prompt.submit` with origin `plugin` and `turn.start` for the continuation | The order core assumes |
| Which trigger does our compaction carry? | `plugin` for `$.session.compact`, `manual` for `/compact` in an Orca chat | Ours is known by its instructions, not by the trigger alone |
| How does a failed compaction show? | The host repeats the summary request 4 times. Then `session.compact` throws `Error during compaction: API Error: 400 ...` and `$.session.compact` rejects. `$.command.run` of `/compact` resolves as if it had worked | In an Orca chat the error is taken from the `session.compact` hook |
| How does a stop show? | `session.stop` with `source: 'user'` and `via: 'terminal'` or `'client'` comes first, then the compaction throws `API Error: Request was aborted.` `$.session.compact` rejects with `Compaction canceled.` | `session.stop` decides |
| What happens to text typed into a running turn? | Terminal: `prompt.submit` comes at once with a `turnId`; if the turn does not take the text, it opens the next turn. Orca chat: `prompt.submit` comes after the turn has ended | In both the person takes over and no continuation is sent |
| What is `turn.start`'s text? | The same as in `prompt.submit`. A plugin's prompt has `The evercontext plugin sent a message: ` before it. A slash command is raw in `prompt.submit` and has `<command-name>` tags here and in the message list | Typed text can be matched by equality, once a command is put back in its typed form |
| What does `$.session.messages()` list after a compaction? | The older messages stay, with one more that starts `This session is being continued`. An Orca chat adds the `/compact` line and its output | Fewer messages is no receipt; one more summary is |
| What is `messageCount` at the first request? | 11 in a headless session, 12 at a terminal: it includes attachments and reminders | Not used to recognise a new conversation |
| Do the summary request and `$.model.fork` raise `turn.step`? | No | Steps need no filter for compactions |
| Can a mod overrule a Stop hook? | Yes, `preventContinuation` on `classic.Stop` ends the turn. Without it the host gives up after 9 blocks in a row | `releaseStopHooks` works |
| What does a turn that ends in an API error report? | `turn.complete` with `isAborted: false` and reason `error` | It counts as an ordinary end, so a queued request still runs |
| What if a `UserPromptSubmit` hook blocks a prompt? | `prompt.submit` was already raised, its result has `drop`, and no turn opens | The person has spoken: a queued request compacts and waits for them |
| How do options reach a mod loaded with `--plugin-dir`? | From `pluginConfigs` in the settings, under `evercontext@inline` or `evercontext` | The live tests use it |

Limits of these measurements:

- The context after a compaction was 2.6k to 3k tokens. That is the mock's short summary and says nothing about P with a real model.
- The headless session was started by the test with Orca's variables set, not by Orca itself.
- Whether a conversation with too few messages is refused with `skip` or with an error was not measured. The adapter takes either as final.
- No run against a real model: a throwaway profile has no login, and the tests do not copy one.

### Limits of the probe


- The dsh probe makes the call the web client's stop request ends in, `agent.cancel({ kind: 'user' }, { keepInbox: true })`. It does not press the key; the web client binds stop to Esc Esc.
- A dsh turn can also be aborted by `parent`, `hook` or `disposed`. Those causes are in dsh's source and were not triggered.
- Cache reads come from the mock. That a fork reads the real prompt cache is not measured here.
- Temporary file and rename protects readers. It does not stop two writers from losing each other's change; `Files.update` needs `ifVersion` on Claude Code for that, and there a reader can see a partial file.

## Earlier plugins

Evercontext replaces three separate plugins. The Pi plugin's history is here as the tag `history/pi`. The histories of the Claude Code and dsh plugins were not brought over, because their commit metadata contains personal data; they remain in their own repositories.
