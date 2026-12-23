# Contributing

The most useful things you can send are bug reports with the `/compact-wise` output, and cases where the model agreed to compact at a bad moment, with the `judge:compact` row from `log.jsonl`. Remove private text first: a row can name files and tasks, and handoffs hold your messages word for word.

## Pull requests

1. Fork, branch from `main`, and keep the change to one topic.
2. Run what CI runs. Node 24 or later:

   ```sh
   npm ci
   npm run check
   npm test
   npm run test:claude  # needs the claude CLI
   ```

   `npm run check` runs the type checker and `scripts/check.js`: the versions agree, the lock file matches `package.json`, `core/` is pure, and code is ASCII outside `core/strings.js`. CI runs the tests on Linux, Windows and macOS.
3. Add or update a test for a change in behaviour, and break the code once to see it fail. After a change in `core/`, `node tests/mutate.js` does that for the whole directory.
4. A change that users notice goes into `CHANGELOG.md`.
5. Change the documents in the same pull request, in both languages: `README.md` with `README.zh-cn.md`, `docs/en` with `docs/zh-cn`. If you cannot write Chinese, say so in the pull request and the maintainer will translate.

Pull requests are merged by rebase only. There are no squash or merge commits, so each of your commits lands on `main` as it is. Make every one a conventional commit (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `ci:`) that passes the checks.

## Scope

- Claude Code, dsh and Pi. The decisions are the same on all three and live in `core/`; an adapter only translates.
- No runtime dependencies, no build step, no network calls.
- A new price or model in `core/lines.js` needs the public price page it comes from and the date you read it.
- What a host does is measured, not assumed. The results are in [DESIGN](./docs/en/DESIGN.md#measured-host-behaviour), and the probes are in `tests/live`.
- Fixtures and examples use made-up data only.

[AGENTS.md](./AGENTS.md) has the layout and the rules for the code.

## Releases

The maintainer does these. The version is in four places, and `npm run check` fails when they differ:

1. `package.json`
2. `package-lock.json`
3. `.claude-plugin/plugin.json`
4. the first heading of `CHANGELOG.md`, apart from `Unreleased`

A `v*` tag starts the release workflow. It runs CI and makes the GitHub release from the changelog section. A version with a hyphen, such as `1.0.0-rc.2`, becomes a pre-release.

## License

Contributions are licensed under MIT and Apache-2.0, the same as the project.
