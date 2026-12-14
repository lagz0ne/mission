# Handoff: depth

Written 2026-12-14 by the first lead. Repo: `dev/mission`. Mission page: `docs/missions/depth.md`.
Leads so far: one (this one). Do not resume it.

## Goal
A leg can hold legs, one level deep (`--under`), legs can wait on legs (`--waits a,b`, beads' blocks), and the road
reads like a git tree (fork, rail, merge).

## Done
- Page agreed by the human, 2026-12-14, as written. That is the yes for the new output (rails, ⊘ marks, blocks:
  lines, the parent hint, the rules line, the usage line); roads with no nesting and no non-ask waits print as before.
- `--under`, depth 1, cut and --after refusals: 1276f39. Rails in `mission road`: 7995d14 (taken in by a mission/app
  commit) + 637d5f5. `--waits a,b`, ⊘ / blocks:, cycles refused: 114442a. Leg card lines, parent done hint, rules
  line: 90141af. Chat road block draws the branch: 9c3b008. App contract leg `under`/`waits`: c7b23fb. All pushed.
- Checks: tinker check OK, bun test 486/486 (offload); golden cases `depth under|cuts|road|fold|waits` in
  `test/loop-cases.ts`; live compare on 43 ledgers: 0 differences except tinkered/ui-v1 (a non-ask wait, as meant).

## In flight
In the ledger: `mission ledger mission/depth --verify`. Nothing open. Legs left: `install` (ask), `brief-branch`.

## Next steps
1. With the human's yes on `install`: `bun run build`, `cp ~/.local/bin/mission ~/.local/bin/mission.prev`,
   `bun scripts/switch.ts to`, then `mission road mission/depth` with the live bin; way back:
   `bun scripts/switch.ts to ~/.local/bin/mission.prev`.
2. `brief-branch`: mission/app draws it in `app/src/chats/mission-chat.tsx` (agreed 12-14, after its keys and
   resize legs). Check it live when it says so; it also deploys 9c3b008 and c7b23fb.
3. Then `mission leg mission/depth end now` and the Done-when review.

## Waiting on the human
- `install`: put the new binary live. Pick: yes.

## How
- One golden case: `bun scripts/golden-record-loop.ts "<name>"`, read the diff; test: `bun test test/tinker/loop.test.ts -t depth`.
- Full: `offload --pull tinker.graph --pull tinker.effects -- bunx tinker check --write`; `offload -- bun test`.
- App, while another lead has uncommitted work: `git archive HEAD` into a work tmp dir, copy your files on top,
  `offload --host vibea2 --dir <dir> -- sh -c "bun install --frozen-lockfile; cd app && bun install --frozen-lockfile && bun run check:plain"`.
- One app browser test: `offload --host vibea2 -- sh -c 'cd app && bun install --frozen-lockfile && bun --bun vp test run --project browser tests/browser/<f>'`
  (without the app install, vite cannot find @tailwindcss/vite). `VITE_SHOT=1` makes road-fence's test save a PNG.

## Traps
- `mission leg ... --waits <ask>` needs the text argument too; without it: "unknown: <ask>".
- codex has no login here: cross-review with a fresh Fable agent.
- An offload check in `mission open/close --check` times out while offload waits for a slot; keep proof in notes.
- The plugin core (`server/core`) keeps one-name waits and a flat road: it is installed only as a test.
- tinker's rules refuse a new plain helper function in src/mission: inline it or use a Map.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/depth --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/depth`.
