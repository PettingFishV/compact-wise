# Migration

From claude-code-self-compact, dsh-self-compact or pi-self-compact to CompactWise. If you ran a release candidate, when the plugin was called evercontext, go to [From evercontext](#from-evercontext-release-candidates).

Remove the old plugin before you install the new one. With both, the model sees two `compact_now` tools and two timers run. There is no compatibility code: old names and old settings keys are not read. To install from a local clone instead of GitHub, use the commands in the [README](../../README.md#from-a-local-clone).

## Before you start

1. Close all sessions of the host. A running session keeps the old plugin.
2. Copy the files you are about to change, so that you can go back:

| Host | Files |
| --- | --- |
| Claude Code | `settings.json`, `plugins/installed_plugins.json` and `plugins/known_marketplaces.json` in `~/.claude`. If you use `CLAUDE_CONFIG_DIR`, the same files in each of those directories. For a plugin in project scope, also `.claude/settings.json` in that project |
| dsh | `package.json`, `pnpm-lock.yaml` and `cordis.patch.yml` in `~/.dsh/profiles/<name>/` |
| Pi | `~/.pi/agent/settings.json`, and `.pi/settings.json` in projects that use it |

Leave the old data directory where it is. Sessions compacted by the old plugin name handoff files in it.

## Names

| | Old | New |
| --- | --- | --- |
| Claude Code plugin | `self-compact@claude-code-self-compact` | `compact-wise@compact-wise` |
| Claude Code tool, full name | `mcp__self-compact__compact_now` | `mcp__compact-wise__compact_now` |
| dsh package | `dsh-self-compact` | `compact-wise` |
| dsh row id | `self-compact` | `compact-wise` |
| Pi settings key | `selfCompact` | `compact-wise` |
| Pi command | `/self-compact` | `/compact-wise`, now on Claude Code and dsh too |
| Pi recall tool | `self_compact_recall` | `compact_wise_recall` |
| Handoff field, Claude Code | `next` | `next_step` |

If a permission rule, hook or instruction file names the old tool, change it there too.

## Data directories

| Host | Old | New |
| --- | --- | --- |
| Claude Code | `~/.claude/self-compact` | `~/.claude/compact-wise` |
| dsh | `~/.dsh/self-compact` | `$DSH_HOME/compact-wise`, by default `~/.dsh/compact-wise` |
| Pi | `<agent directory>/self-compact` | `<agent directory>/compact-wise` |

Only `profile.json`, the learned sizes, is worth copying. Its format is the same. Without it each project learns again, and trusts its own estimate after three compactions. Do not copy the logs: the row names differ. Run only the lines for the hosts you have. If `DSH_HOME` is set, the dsh target is `$DSH_HOME/compact-wise`. The Claude Code target is the same for every `CLAUDE_CONFIG_DIR`.

```sh
mkdir -p ~/.claude/compact-wise && cp ~/.claude/self-compact/profile.json ~/.claude/compact-wise/
mkdir -p ~/.dsh/compact-wise && cp ~/.dsh/self-compact/profile.json ~/.dsh/compact-wise/
mkdir -p ~/.pi/agent/compact-wise && cp ~/.pi/agent/self-compact/profile.json ~/.pi/agent/compact-wise/
```

In PowerShell, where `mkdir` fails on a directory that exists and the copy is then skipped:

```powershell
New-Item -ItemType Directory -Force ~/.claude/compact-wise, ~/.dsh/compact-wise, ~/.pi/agent/compact-wise | Out-Null
Copy-Item ~/.claude/self-compact/profile.json ~/.claude/compact-wise/
Copy-Item ~/.dsh/self-compact/profile.json ~/.dsh/compact-wise/
Copy-Item ~/.pi/agent/self-compact/profile.json ~/.pi/agent/compact-wise/
```

## Claude Code

```sh
claude plugin uninstall self-compact@claude-code-self-compact
claude plugin marketplace remove claude-code-self-compact
claude plugin marketplace add PettingFishV/compact-wise
claude plugin install compact-wise@compact-wise
```

Uninstalling deletes the old settings. Take their values from your copy of `settings.json`, under `pluginConfigs`, and set them again under the new names. All values are strings here:

```sh
echo '{"language": "zh"}' | claude plugin configure compact-wise@compact-wise --values-stdin
```

| Old setting | New setting |
| --- | --- |
| `silentCompact` | `quietCompact` |
| `language` (default `en`) | `language`, not set by default. It now also names the chat language. Keep `en` only if you chat in English |
| `quietGainK` (70), `steerGainK` (130) | The same names. Not set: 70 and 130, scaled by the model's cache price. A value you set is not scaled |
| `quietAfterMin` | The same. The minimum of 1 is gone; any number above 0 works |
| `enabled`, `releaseStopHooks` | The same |

The old plugin can be installed in user and in project scope at once. `claude plugin list` shows one entry with its scope for each. The first command above removes only the one in user scope. Remove the other in its project: `claude plugin uninstall self-compact@claude-code-self-compact --scope project`.

If you use several configuration directories, repeat all the steps, settings included, with `CLAUDE_CONFIG_DIR` set to each. Where these directories share one `plugins` directory through a link, the second uninstall fails with "not found in installed plugins". Then delete the old plugin's entries from `enabledPlugins`, `extraKnownMarketplaces` and `pluginConfigs` in that `settings.json` by hand, and go on with the two commands that install CompactWise.

## dsh

CompactWise needs dsh 0.3.0-alpha.1 or later, and `dsh plugin` needs pnpm on `PATH`. dsh-self-compact also ran on 0.2.2.

```sh
dsh plugin --profile <name> remove dsh-self-compact
dsh plugin --profile <name> add github:PettingFishV/compact-wise
```

Do this for each profile. In its `cordis.patch.yml`, change `id: self-compact` to `id: compact-wise`, then restart dsh. Settings in a row that still has the old id are ignored.

| Old setting | New setting |
| --- | --- |
| `quietGainK` (140), `steerGainK` (250) | The same names. Not set: 70 and 130, scaled by the model's cache price, which gives 105 and 195 on DeepSeek Flash. Set 140 and 250 to keep the old lines |
| `language` | The same. It now also names the chat language |
| `enabled`, `quietCompact`, `quietAfterMin`, `dataDir` | The same. `0` is no longer accepted for the minutes and gains |
| `continuation`, `debounceMs`, `retryDelayMs`, `maxRetries`, `idlePollMs`, `maxIdlePolls`, `maxIdleWaitMs` | Gone, and ignored |

An invalid value no longer stops the plugin from loading: the default is used and the log has a `config-invalid` row. In headless and SDK runs `compact_now` is still listed, but declines.

## Pi

```sh
pi remove <old source>
pi install git:github.com/PettingFishV/compact-wise
```

`pi list` shows the old source. If it is listed for a project, run `pi remove -l --approve <old source>` there. In `settings.json` rename the key `selfCompact` to `compact-wise`. All keys inside it keep their names, meanings and defaults, except that `language` now also names the chat language. Restart Pi.

A request to compact a small context now opens a dialog. The old plugin checked the wording of your message.

## Check

1. The host lists only the new plugin: `claude plugin list`, `dsh plugin --profile <name> list`, `pi list`.
2. In a new session, `/compact-wise` shows the lines, and the model names exactly one `compact_now` tool.
3. `log.jsonl` in the new directory has a `loaded` row, and the old log no longer grows.

## Going back

Close all sessions, uninstall CompactWise as the [README](../../README.md#uninstall) says, restore the files you copied in every configuration directory and profile, and then:

| Host | Command |
| --- | --- |
| Claude Code | `claude plugin marketplace add PettingFishV/claude-code-self-compact`, then `claude plugin install self-compact@claude-code-self-compact` |
| dsh | `dsh plugin --profile <name> install`. It installs what the restored `package.json` names |
| Pi | `pi list` shows the restored source. If it is a local path, you are done. Otherwise run `pi install <that source>`. Another source would add a second copy, and Pi would not start |

The old data directory was not touched, so the old plugin goes on where it stopped.

## From evercontext (release candidates)

CompactWise 1.0.0 is the plugin that was called evercontext up to 1.0.0-rc.2. The settings and the file formats are the same; the names are new, and the old ones are not read. Remove evercontext first: neither plugin checks for the other, so with both installed two timers run and both offer `compact_now`.

1. Close all sessions of the host, and copy the files under [Before you start](#before-you-start).
2. Uninstall the old plugin:

| Host | Command |
| --- | --- |
| Claude Code | `claude plugin uninstall evercontext@evercontext`, then `claude plugin marketplace remove evercontext` |
| dsh | `dsh plugin --profile <name> remove evercontext`, for each profile |
| Pi | `pi remove <source>`, with the source that `pi list` shows |

3. Copy the learned sizes and the handoff files. Run only the lines for the hosts you have. A file that does not exist yet is reported and the rest is copied:

```sh
mkdir -p ~/.claude/compact-wise && cp -r ~/.claude/evercontext/profile.json ~/.claude/evercontext/handoff ~/.claude/compact-wise/
mkdir -p ~/.dsh/compact-wise && cp -r ~/.dsh/evercontext/profile.json ~/.dsh/evercontext/handoff ~/.dsh/compact-wise/
mkdir -p ~/.pi/agent/compact-wise && cp -r ~/.pi/agent/evercontext/profile.json ~/.pi/agent/evercontext/handoff ~/.pi/agent/compact-wise/
```
In PowerShell:

```powershell
New-Item -ItemType Directory -Force ~/.claude/compact-wise, ~/.dsh/compact-wise, ~/.pi/agent/compact-wise | Out-Null
Copy-Item -Recurse ~/.claude/evercontext/profile.json, ~/.claude/evercontext/handoff ~/.claude/compact-wise/
Copy-Item -Recurse ~/.dsh/evercontext/profile.json, ~/.dsh/evercontext/handoff ~/.dsh/compact-wise/
Copy-Item -Recurse ~/.pi/agent/evercontext/profile.json, ~/.pi/agent/evercontext/handoff ~/.pi/agent/compact-wise/
```
4. Install CompactWise with the commands for your host above.
5. Carry the settings over. The keys and values stay as they are:

| Host | Settings |
| --- | --- |
| Claude Code | Uninstalling deletes them. Take them from your copy of `settings.json`, under `pluginConfigs`, and set them with `claude plugin configure compact-wise@compact-wise --values-stdin` |
| dsh | In `cordis.patch.yml`, change `id: evercontext` to `id: compact-wise` |
| Pi | In `settings.json`, rename the key `evercontext` to `compact-wise` |

The command is now `/compact-wise`, the Claude Code tool `mcp__compact-wise__compact_now` and the Pi recall tool `compact_wise_recall`. Leave the old data directory in place while you still resume sessions from before: they name handoff files in it. Then go through the [Check](#check).
