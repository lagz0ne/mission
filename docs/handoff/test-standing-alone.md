# Handoff: test-standing-alone

Written 2026-12-16 by the first lead. Repo: this repo (worktree branch `m-test-standing-alone`). Mission page:
`docs/missions/test-standing-alone.md`.
Leads so far: one (this file's writer). Do not resume it.

## Goal
Prove a clean machine installs Mission standing alone (own Paseo daemon) from README.md only, in a throwaway
container; fix the gaps; make `mission doctor` name a missing dependency and its fix.

## Done
- Mission page agreed by the human, 2026-12-16: "Page: yes as written." This is Duke's yes (CLAUDE.md rule) for the
  doctor output change in Done when 3: MISSING lines only when a dependency is missing, exit 2 before the audit; on a
  good machine the output stays byte for byte.
- Sandbox: `test/sandbox/Containerfile` (bare, full), `test/sandbox/steps.sh`, `scripts/sandbox.ts` (239c209, 516bc3b).
  The full run passes from README alone (bun 1.4.4, Node 22.16.0, Debian trixie): build, setup, server install,
  daemon start/status, doctor, status exit 0. Steps named `*-gap-*` show the messages a reader meets.
- `mission doctor` checks dependencies first: `server/deps-check.ts`, wired in `cmds/mission.ts` (41b1f65).
- README: what to install, the MISSING lines, the sandbox (5a885fb).
- unoci (asked by the human 12-16) probed: its guest has no outbound network, so it cannot run the install. Not used.

## In flight
In the ledger: `mission ledger mission/test-standing-alone --verify`. Take the leg that is `now` on the road first.

## Next steps
1. See the road. Open ideas, not agreed: run the sandbox in CI; an `app/` install in the sandbox.

## Waiting on the human
- none

## Traps
- The docker socket is closed to this user (not in the docker group, no sudo), here and on the offload host. Use
  podman; `CONTAINER=docker` works where docker is open.
- offload sends no .git: steps.sh makes the checkout a git repo (git init + commit) first.
- A container has no user systemd: the own daemon needs `"daemonUnit": ""` there (the start says so).
- tinker.graph conflicts on rebase: take main's, then `bunx tinker check --write` via offload and commit it.
- codex exec dropped its connection twice (12-16); a fresh Fable agent did the cross-review.

## How
- Sandbox: `offload --host <host> --no-install --timeout 45min --pull test/sandbox/out -- bun scripts/sandbox.ts bare full`,
  then `bun scripts/sandbox.ts --check full` (evidence: test/sandbox/out/full.log, gitignored).
- Ship: `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/test-standing-alone --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/test-standing-alone`.
