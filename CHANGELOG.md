# Changelog

## 1.0.1

The plugin code is the same as in 1.0.0. That version has a tag but no GitHub release, because one of its tests failed on macOS.

- Tests: the test of a dead lock accepts that the lock is already gone. The lock code was right.
- Docs: 1.0.0 has now run with a real model on all three hosts, see [TESTING](./docs/en/TESTING.md).

## 1.0.0

- The plugin is now called CompactWise, and `compact-wise` wherever a name has to be typed: the repository, the package and plugin id, the command, the settings key on dsh and Pi, and the data directory. The Pi recall tool is `compact_wise_recall`. Old names are not read; to switch, see [MIGRATION](./docs/en/MIGRATION.md#from-evercontext-release-candidates). In resumed sessions, lines under the old name are still known as the plugin's own.
- Docs: installing from a local clone, pnpm for dsh, the data directory that Claude Code configurations share, and a fuller backup and two-scope removal in the migration guide.
- Claude Code: a message you send while a compaction runs now takes over, in an Orca chat and at a terminal, as on the other hosts. Before, the automatic continuation still ran after it.
- A message typed while a compaction runs is no longer told that the context was compacted before that is known. It is told that a compaction was running.
- Claude Code: a message of only pasted text or an image counts as yours. Before, it did not stop the automatic continuation.
- Claude Code: the log moves to `log.1.jsonl` at 2 MB also with Chinese text in it, keeps getting rows when it cannot be moved, and a write that fails leaves no temporary file.
- dsh and Pi: a lock left by a process that died, which cannot be removed at once, is tried again for about 2 seconds. Before, the tries were used up within a fraction of a second, and that update was lost.
- When the host does not tell the size after a compaction (Claude Code in an Orca chat, Pi), the texts name only the size before, instead of `22% -> ?`.

## 1.0.0-rc.2

- After a compaction, the model is told not to repeat a next step that another turn, such as one that answered mail, has already done.

## 1.0.0-rc.1

First release candidate. One package for Claude Code, DeepSeek Harness (dsh) and Pi replaces three separate plugins: claude-code-self-compact, dsh-self-compact and pi-self-compact. To switch, see [MIGRATION](./docs/en/MIGRATION.md).

### What it does

- Quiet compaction: some minutes after a turn, a large context is put to the model in private. It compacts only when the model says that this is a good point.
- `compact_now`: in a long turn the model writes a handoff and asks for the compaction itself. The work resumes at its next step.
- The lines are measured from the size a compaction leaves behind, which is learned per project, and scaled by the price of a cache read for the model in use. They stay below a price jump at large prompt sizes.
- `/evercontext` shows the size and the lines, `/evercontext now` compacts at once.
- One log format on all hosts: [LOG-FORMAT](./docs/en/LOG-FORMAT.md).

### Changed from the three earlier plugins

All hosts:

- A `compact_now` that finally fails resumes the task.
- Pending items and drafts are never cut.
- Code, paths, logs, and mail and automation runs sent by Orca no longer decide the chat language.
- An invalid setting keeps its default and is reported.
- A compaction that never answers ends after 10 minutes.
- `enabled: false` declares no tool.

Claude Code:

- A failed `/compact` in an Orca chat is reported as a failure.
- A stop is recognised by the host's event, not by its error text.
- `silentCompact` is now `quietCompact`, and the handoff field `next` is now `next_step`.

dsh:

- The default lines are 70k and 130k, scaled by price, in place of 140k and 250k.
- The model hears of a compaction only once it is in the log.
- Requires dsh 0.3.0-alpha.1 or later. In headless and SDK runs `compact_now` declines.
- New: the command, and `Esc` drops a queued request.

Pi:

- A stop is recognised by the compaction's signal.
- The settings key is `evercontext` and the recall tool `evercontext_recall`.
- A small context is compacted on request after a dialog. The earlier check of the user's wording is gone.
