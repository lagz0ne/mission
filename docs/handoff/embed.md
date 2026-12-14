# Handoff: embed

Written 2026-12-14 by the agent that set the mission up. Repo: `dev/mission`. Mission page: `docs/missions/embed.md`.
Leads so far: none. You are the first.

## Goal
Mission as its own Paseo client: README says so; research how to embed a Paseo daemon in Mission and reach other
Paseo daemons daemon to daemon; the human picks; then plan the build.

## Done
- The mission page, `docs/missions/embed.md` (not yet agreed by the human).

## In flight
Nothing yet. Make the road first.

## Next steps
1. Road: `readme` (now), `research-embed`, `research-p2p`, `pick` (ask, waits on both research legs), `plan`,
   `end`. Bring the page to the human with the road; ask for the yes in one line.
2. `readme`: rewrite README.md and OVERVIEW.md (Done when 1). Read docs/missions/bin.md and app.md and app/README.md
   first; keep it short. Show the human the new text before you commit it.
3. Research legs can run beside it: one Explore or general-purpose agent each, sources cited, into
   `docs/research/embed.md`.

## Waiting on the human
- The page's yes.

## Traps
- mission/app has a live lead with uncommitted files in `app/`. Commit only your own paths; never `git add -A`.
- `mission start` reads this file from the ref: ship it before a new lead starts.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/embed --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/embed`.
