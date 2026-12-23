# What has been tested

This page covers version 1.0.0-rc.2.

The checks in real hosts ran on Windows 11 with Claude Code 2.1.357, dsh 0.3.0-rc.4 and Pi 1.10.0. They have run on Windows only. The unit and contract tests also run on Linux and macOS.

Most of the checks in real hosts use a scripted model. With real models there have been only a few short runs: `compact_now` and the resumed work once on each host, and the private question once, on Claude Code at 98k tokens.

## Not verified

- The private question with a real model on dsh and Pi, and `compact_now` with a real model in a large context on any host.
- On Claude Code, a session with a real model at a terminal, and a session that Orca itself started. Both were tested with the scripted model, the second with Orca's environment variables set.
- In dsh's terminal app, a community package, one press of Esc did not stop a running compaction.

How each host behaved when measured is in [DESIGN](./DESIGN.md#measured-host-behaviour).
