# Handoff files

One file for each mission: `docs/handoff/<mission-slug>.md`. It holds the next jump: what to do first and why.
The ledger (`mission ledger <project>/<slug>`) holds the open work. The chat holds nothing.
`mission start` gives this file to a new lead, and it starts from it. The lead keeps it current, rewrites it
before it stops (replace, do not append), and ships it.

Record each registered Mission doer on the Doer: line. Past workflow choices are historical only.
Leads plan and review. If dispatch fails, record the blocker or ask for access. Leave builds, validation and fixes to Mission doers.

Rules:
- At most about 60 lines. Short sentences. Keep paths, commands, task ids and commit hashes exact.
- Facts only. Unknown: write "unknown" and how to check it.
- Open work is in the ledger, not here. Before you write this file, add a line to each open stream
  (nothing open: `mission log <project>/<slug> - "nothing open: <why>"`).
- Never write secrets, tokens, passwords or keys.

Form:

```markdown
# Handoff: <mission>

Written <date> by <agent id>. Repo: `<repo path>`. Mission page: `<path>` (or "none").
Leads so far: <old ids>. Do not resume them.

## Goal
One or two sentences.

## Done
- <shipped items, with commit hash or task id>

## In flight
In the ledger: `mission ledger <project>/<slug> --verify`. Name here only the stream to take first, and why.

## Next steps
1. <the very next action>
2. ...
3. ...

## Waiting on the human
- <open questions, with your pick; "none" if none>

## Traps
- <what failed or wasted time; do not repeat>

## Start here
1. Read this file and the mission page.
2. Run `mission ledger <project>/<slug> --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. <mission check, such as `bun scripts/task.ts list --tag m-<slug>`>
```

Commands (`~/.local/bin/mission`):
- `mission list` shows each handoff file and its lead.
- `mission start <project>/<slug>` starts a new lead from this file.
- `mission status` shows each lead: context, age, generation.
- `mission retire <project>/<slug>` ends a mission's lead (the human runs it).
- `mission open|log|close <project>/<slug> <stream> "<text>" [--check "<cmd>"]` writes the ledger; `mission ledger <project>/<slug> [--verify] [--all]` reads it.
  `--check "tool: <step>"` is a step for a tool (such as Doop); `--verify` prints it as DO. Stream `-` is the mission note.
