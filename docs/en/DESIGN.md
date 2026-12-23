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
| `hosts/node-files.js` | File access shared by dsh and Pi: writes through a temporary file, locked updates, retries on Windows locks, rotation |
| `hosts/orca-text.js` | What Orca types into a session, for all three: mail, automation runs, reminders, and its notes around a message |
| `hosts/typed-text.js` | What a person typed, for dsh and Pi: without what Orca sends, injected context, pasted blocks and summaries |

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
| A person writes meanwhile | Between turns, or while it compacts: their message opens a turn, so nothing is submitted. Where the host tells of that message only after the compaction, the continuation waits until the host's queue is empty. Into the running turn: that turn ends as usual, so the work resumes, and the text says that their message has priority |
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

### The interface between core and hosts

`core/types.d.ts` is the contract. The reasons for its less obvious parts:

| Part | Reason |
| --- | --- |
| `createController` takes the result of `resolveConfig`, not the config | Core reports invalid settings once, for all hosts |
| `Session.confirm` is optional, per session | An Orca chat on Claude Code has no dialog |
| `caps.exactAfter` | Only dsh can measure the next request right after a compaction |
| `caps.toolResultChars` | Only Pi's summarizer cuts tool results, and the private question has to say so |
| `Session.head` | Pi can estimate P from its prompt before anything is measured |
| `Usage.model` | The ratio table and the price jumps need it |
| `Usage.messages` | Tells the first request of a new conversation from a resumed one |
| `CompactResult.unconfirmed` | An Orca chat can compact without a receipt, and the next request then must not be learned as P if it is still large |
| `Session.status` always gets a view with its text, `idle` included | The texts are shared, and Pi's footer needs the distance to the quiet line |
| `Session.userTexts().recent` reaches as far back as the host can | Language detection has to see past a run of mail |
| `step` and `toolResult` return nothing; `lines` is a call of its own | A steer line is found when a request ends but is delivered with a later tool result, and by then `compact_now` may be queued. dsh can only deliver at the next step, and Claude Code only on a text result, so the adapter takes the lines when it can deliver them |
| `Files.append` takes the size at which to rotate | Rotation is one rule, and only the adapter can see the file size |
| `Files.write` and `update` name the Windows retries | Measured below |

## Decisions in the dsh and Pi adapters

| Topic | dsh | Pi |
| --- | --- | --- |
| Turn | `turn/start` to `turn/end` in `session/event`. `agent/status` covers several turns in one | `agent_start` to `agent_settled`. `agent_start` can repeat within one run |
| A person writes | `agent/inbox/inserted`, which also comes during a compaction | `input`, then `before_agent_start`. Input from an extension is not a person's |
| Size | Measured before each request. The host knows none before its first answer, so the end of a first turn reports it | The answer's usage |
| Size after a compaction | Measured at once, and learned as P | Learned from the next request |
| The private question | The last request plus one message, through `ctx.llm` | The last request plus one message, through the model registry |
| The model's own notes | Put in the inbox for the next turn once the compaction is in the log, because the summarizer takes no instructions. A failed compaction leaves no note | Part of the summary instructions |
| Compaction engine | The one of the session's preset, then the agent's, then the global one. Without any, `compact_now` says it is inactive | `ctx.compact` |
| Price | The table in core | `model.cost`, unless it is all zero |
| Off | Headless and SDK runs, subagents | Print and JSON mode, subagents |
| Only here | | `compact_wise_recall` reads text from before a compaction; with `strategy: "handoff"` the handoff stands in for the summary |
| Settings | The `compact-wise` row's `config` | `settings.json#compact-wise` |

A message whose pasted part carries no mark cannot be told from typing, on either host. On Pi a message that another extension sends as the user looks typed in the history.

### Tests

`tests/contract/scenarios.js` is what every adapter must do, `sessions.js` what dsh and Pi must do as well, and `tests/hosts/` covers what is particular to one host; both use scripted stand-ins for the hosts. `tests/live/e2e.js` runs the dsh and Pi adapters in the installed hosts, `tests/live/claude.js` the Claude Code adapter.

`tests/core/` runs against a fake host and a fake clock. `node tests/mutate.js` breaks core in one place at a time, on copies, and fails if a change goes unnoticed or a core test never fails.

Whole conversations are one table of contract scenarios, run against the real adapter and core with only the host stubbed. `tests/hosts/claude.test.ts` holds what only the Claude Code adapter does. `node tests/mutate-claude.js [text]` breaks that adapter the same way as core; it needs the `claude` CLI.

## Claude Code adapter

| Topic | Behaviour |
| --- | --- |
| Compacting | At a terminal `$.session.compact`. In an Orca chat, which runs the session headless, the `/compact` command |
| Receipt in an Orca chat | The result or error the adapter's own `session.compact` hook saw; else one more summary message; else a context smaller by more than 25k tokens; else the compaction is logged as `unconfirmed` |
| Resuming | In an Orca chat the continuation is submitted once `session.state` is `idle`, that is, with nothing in the host's queue. A terminal is idle shortly before it takes text typed during the compaction, so there it has to stay idle for 0.5 seconds. A person's prompt that comes first takes its place, and mail is answered first. A background agent also keeps the session busy, so 5 seconds without a turn are enough too |
| Size after an Orca compaction | Left out of the texts and of `done`: the host gives plugins none, and `$.session.usage()` still shows the old size, until the next request |
| Stopped by a person | `session.stop` with `source: 'user'` while our compaction runs. No error text is matched for it |
| Who opened a turn | The origin of the prompt. A prompt typed into a running turn is remembered by its text, because it may open a turn of its own later |
| `userTexts` | Only what a person typed: what Orca sends (agent mail, automation runs, notes about its own files), hook context, reminders, pasted blocks, command output, summaries and prompts submitted by plugins are removed. Of a slash command the arguments stay when they are more than one word, as in `/goal fix the build` |
| New conversation | Told by the length of `$.session.messages()` at the first request |
| `compact_now` and `/compact-wise` | Registered at a terminal and in an Orca chat. Elsewhere nobody could answer, so they would only cost tokens |
| `/compact-wise now` | Answers at once and compacts a second later, because a compaction inside the command's own turn would wait for itself. The outcome is a toast |
| Stop hooks | With `releaseStopHooks: true` a Stop hook that blocks is overruled while a compaction is queued. After a forced end that did not compact, the next end has to come by itself. Off by default |

## Measured host behaviour

Measured on 2026-12-23, Windows 11, with Claude Code 2.1.356, dsh 0.3.0-rc.4 and Pi 1.10.0, all against a local mock model. Run it again after a host upgrade:

```sh
node tests/live/install.js   # real install from GitHub into throwaway profiles
node tests/live/probe.js     # the table below
node tests/live/e2e.js       # the dsh and Pi adapters at work, and the order of events
```

The first two take `claude`, `dsh` or `pi` as arguments, `e2e.js` takes case names such as `dsh-quiet`. All need the host CLIs on PATH and are not part of CI. `install.js` and `e2e.js` pass or fail; `probe.js` prints measurements to compare with this page.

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
| What happens to a message sent to an Orca chat while `/compact` runs? | `prompt.submit` comes 0.1 to 0.3 seconds after `$.command.run` has resolved. No event tells of it before, but `session.state` stays `busy`; without a message it turns `idle` within 0.1 seconds. A prompt submitted by a plugin in between runs after the message, and that plugin does not see its own `prompt.submit` (real model) | The continuation waits for `idle` |
| And to text typed at a terminal while `$.session.compact` runs? | `session.state` turns `idle` when the compaction ends, and `prompt.submit` comes 70 to 160 ms after that. No queue record is raised and there is no call that lists the queue | At a terminal the continuation waits 0.5 seconds more |
| What is `turn.start`'s text? | The same as in `prompt.submit`. A plugin's prompt has `The compact-wise plugin sent a message: ` before it. A slash command is raw in `prompt.submit` and has `<command-name>` tags here and in the message list | Typed text can be matched by equality, once a command is put back in its typed form |
| What does `$.session.messages()` list after a compaction? | The older messages stay, with one more that starts `This session is being continued`. An Orca chat adds the `/compact` line and its output | Fewer messages is no receipt; one more summary is |
| What is `messageCount` at the first request? | 11 in a headless session, 12 at a terminal: it includes attachments and reminders | Not used to recognise a new conversation |
| Do the summary request and `$.model.fork` raise `turn.step`? | No | Steps need no filter for compactions |
| Can a mod overrule a Stop hook? | Yes, `preventContinuation` on `classic.Stop` ends the turn. Without it the host gives up after 9 blocks in a row | `releaseStopHooks` works |
| What does a turn that ends in an API error report? | `turn.complete` with `isAborted: false` and reason `error` | It counts as an ordinary end, so a queued request still runs |
| What if a `UserPromptSubmit` hook blocks a prompt? | `prompt.submit` was already raised, its result has `drop`, and no turn opens | The person has spoken: a queued request compacts and waits for them |
| How do options reach a mod loaded with `--plugin-dir`? | From `pluginConfigs` in the settings, under `compact-wise@inline` or `compact-wise` | The live tests use it |

### Order of events on dsh and Pi

As `tests/live/e2e.js` recorded it. `**` marks a row of the plugin's log. dsh ran as the ACP app, which is what Orca starts, and as the web app; both gave the same order.

| Case | dsh | Pi |
| --- | --- | --- |
| A person's turn | `inbox/inserted`, status running, `turn/start`, `inbox/claimed`, `user/message`, request, `turn/end`, status idle | `input`, `before_agent_start`, `agent_start`, request, `agent_end`, `agent_settled` |
| Quiet compaction | question, ** judge:compact, `compaction/start`, summary request, `user/message` (checkpoint), `compaction/end`, notes into the inbox, ** quiet. The next turn claims the notes together with the person's message | question, ** judge:compact, `session_before_compact`, summary request, `session_compact`, ** quiet |
| `compact_now` | ** queued, `turn/end`, 1.5 s, compaction as above, continuation into the inbox, `turn/start`, ** done, ** continued | ** queued, `agent_settled` (the tool ends the run, no further request), 1.5 s, compaction, 0.1 s, continuation run, ** done, ** continued |
| A person writes before it runs | Their turn runs in full, then the compaction, 1.5 s after it. No continuation | The same |
| A person writes during it | `inbox/inserted` at once; the turn starts after `compaction/end`. No continuation. If the summary fails, their turn runs in the full context and the retries go on | The TUI queues the message and sends it after `session_compact`. No continuation. RPC mode refuses it |
| The summary fails for good | Six pairs of `compaction/start` and `compaction/end` with an error, 2 s apart, ** failed, ** resumed, a turn in the full context | Six times `session_before_compact` without `session_compact`, then the same |

- dsh reports no context window before the first answer of a session. An adapter that measures only before requests never sees a first turn of one request.
- The ACP app has no presets, so its engine is global. In the web app each session's preset mounts its own engine, which a plugin reaches only through `agentPresets`.
- The ACP app takes its model from its own row, not from the default model.
- Pi compacts nothing in a session whose recent part, `keepRecentTokens`, holds everything. `ctx.compact` then fails with "Nothing to compact".

Limits of these measurements:

- The context after a compaction was 2.6k to 3k tokens. That is the mock's short summary and says nothing about P with a real model.
- The headless session was started by the test with Orca's variables set, not by Orca itself.
- Whether a conversation with too few messages is refused with `skip` or with an error was not measured. The adapter takes either as final.
- Claude Code with a real model: one headless session with Orca's variables set. `compact_now` ran at 6.8% of the window in 4.6 seconds and the work resumed; the private question at 98k tokens was answered with COMPACT, and the quiet compaction followed. There was no run at a terminal.
- With a real model (DeepSeek V4.1 Flash) dsh and Pi each ran `compact_now` and the continuation once, in its TUI and in a context of 3k to 10k tokens. There the quiet question was not put to a real model.
- The web app was driven through the controller methods the browser's requests end in, not through a browser.
- The TUIs were driven by hand against the mock, not by `e2e.js`: a compaction with its continuation (Pi: with the real model only), and typing during one. The dsh TUI is a community package, 0.21.3, which declares no support for dsh 0.3.0-rc.4 and ran under an exemption.
- One Esc in Pi's TUI stops the compaction and nothing resumes. In the dsh TUI neither one Esc nor two stopped it: the app marks a compaction it did not start itself as not cancellable.

### Limits of the probe

- The dsh probe makes the call the web client's stop request ends in, `agent.cancel({ kind: 'user' }, { keepInbox: true })`. It does not press the key; the web client binds stop to Esc Esc.
- A dsh turn can also be aborted by `parent`, `hook` or `disposed`. Those causes are in dsh's source and were not triggered.
- Cache reads come from the mock. That a fork reads the real prompt cache is not measured here.
- Temporary file and rename protects readers. It does not stop two writers from losing each other's change; `Files.update` needs `ifVersion` on Claude Code for that, and there a reader can see a partial file.

## Earlier plugins

CompactWise replaces three separate plugins. The Pi plugin's history is here as the tag `history/pi`. The histories of the Claude Code and dsh plugins are in their own repositories.
