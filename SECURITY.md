# Security policy

Report a vulnerability in private through [GitHub security advisories](https://github.com/PettingFishV/compact-wise/security/advisories/new), not in a public issue.

Relevant reports include a way to make CompactWise:

- open a network connection of its own, or send session text anywhere but to the model the session already uses
- read or write files outside its data directory, apart from the session files the host gives it to read
- run a command that comes from session text, a handoff or a settings value
- let text from a tool result or a web page pass as an instruction from the user in a handoff

Handoffs and logs are plain files in your home directory and hold your own messages. That they are readable by your user account is by design.

Only the latest release is supported. Expect a first reply within a week.
