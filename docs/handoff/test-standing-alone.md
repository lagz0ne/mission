# Handoff: test-standing-alone

Written 2026-12-16 by the first lead. Repo: this repo (worktree branch `m-test-standing-alone`). Mission page:
`docs/missions/test-standing-alone.md`.
Leads so far: one (this file's writer). Do not resume it.

## Goal
Prove a clean machine installs Mission standing alone (own Paseo daemon) from README.md only, in a throwaway
container; fix the gaps; make `mission doctor` name a missing dependency and its fix.

## Done
- Mission page agreed by the human, 2026-12-16: "Page: yes as written." This is Duke's yes (CLAUDE.md rule) for the
  doctor output change in Done when 3: dependency lines only when one is missing, exit 2 before the audit; the output
  on a good machine stays byte for byte.

## In flight
In the ledger: `mission ledger mission/test-standing-alone --verify`. Take the leg that is `now` on the road first.

## Next steps
1. sandbox: `test/sandbox/Containerfile` (bare and full targets) and `scripts/sandbox.ts`, run rootless podman on
   the offload host (`offload --host <host>`, the pinned host of this repo), log pulled back with `--pull`.
2. bare: write down each README step that fails, with its message.
3. deps-doctor, full-install, readme, ship (see the road).

## Waiting on the human
- none

## Traps
- The docker socket is closed to this user (not in the docker group, no sudo), here and on the offload host. Use podman.
- offload sends no .git: make a checkout inside the container (git init + commit) before the README steps.

## How
- Road: `mission road mission/test-standing-alone`.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/test-standing-alone --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/test-standing-alone`.
