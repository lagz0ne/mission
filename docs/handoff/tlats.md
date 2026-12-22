# Mission: tlats

Lead: see `mission who mission/tlats`. Opened 2026-12-22.
Mode: solo (2026-12-22).
Doer: none.
Accepted: 2026-12-22, the human: "Yes to ask-build with the Tinker additions: pin tla 0.0.24, export or extract ops where needed".

## Mission
Build formal checks of the mission apps step by step with TLA-ts (npm package `tla`, github.com/aidenybai/tla-ts):
it turns TypeScript into TLA+ and model checks it with its own TypeScript port of TLC, with no Java.
Each model is a `<name>.tla.ts` file that imports the real code (no copy) and states the rules that code must keep.

## Done when
1. `bun run tla` checks every model in `tla/` and `tla/app/` and exits 0. Each model has a mutation (a broken rule) that the runner
   shows fails with exit 12, so a pass is never empty.
2. Models cover the doer cap, claims, the road (legs), stream state and mail delivery, plus one app model picked
   after those. Each one imports the shipped code.
3. `docs/tla.md` lists for each model: its rules, bounds, what it leaves out, and the stats of the last run.
4. The runner is in the repo's checks and runs through `offload --host vibea2`.
5. Codex cross-reviews each leg's diff before it is done.

## Done
- t0: tla 0.0.24 pinned; `scripts/tla.ts` runs each model and each planted bug of `tla/breaks.ts` (in a copy of the code).
- Models: doer-cap, doer-cap-parity, claims, road, streams, mail, app/host-list. Rules, bounds and stats: `docs/tla.md`.
- witness: `bun run tla --witness` prints a call for each exit of `paseo.chat.models.load`, and the exits no test reads.
- Codex reviewed after each change; every finding is taken (blind spots in road, mail, streams and host-list).
- The planted-bug check caught main's change of the mail planner (0668addf) in the first rebase; the model follows it.

## Facts
- Run: `bun run tla [model...]`, `--write` for docs/tla.md. Full check from a worktree:
  `offload --host vibea2 --pull tinker.graph --pull docs/tla.md -- bash -c '(cd app && bun install --frozen-lockfile); bun run
  typecheck; bunx tinker graph --write; bunx tinker check; bun run tla --write; bun test'`. The app install is needed for tsc.
- `tla/op.ts` `wired(op, given)` runs a shipped op on its own shipped deps; calls and cells are given by hand. Tinker's scope
  does not run in tla-ts. A promise that another action settles splits an async op at its await.
- Models of app code live in `tla/app` with their own tsconfig (the app's strictness); the root tsconfig leaves them out.
- A new file in server/core needs `bun scripts/stamp.ts`.
- About 20 to 100 states a second on ledger models: keep a model under about 3,000 states.

## Findings
- No bug in shipped code found so far. The two cores agree on the doer cap, claims, streams and the road without --under.
- Host list: a removed host can come back only when answers land out of order. Paseo 0.22.3 answers in order. mission/app knows.
- Test gap: no test reads the read and kept exits of `paseo.chat.models.load`. mission/app knows.
- The plugin core's legs() keeps --waits from before a cut and knows no --under; the command's does not. Not compared.

## Next steps
1. The build shipped (b11a59cd) and every "Done when" check passed. Left: the human retires the mission.
2. Later: a proposal to lagz0ne/tinkered for a model stage in `tinker check` (a public post: the human's yes first).

## Traps
- tla-ts 0.0.24: more than 1 worker stops with "A state refers to an object of another kind" (its issue 2431, fix in its PR
  2478); a compile cache kept between worker settings gives wrong errors. The runner uses 1 worker and a fresh cache.
- tla-ts has no `URL`, no `node:crypto`, and no `Date.parse` of a string that is no date.
- A pass holds inside the bounds only. Never narrow a type or weaken a rule to make a run pass.
- A planted bug no rule catches may be harmless (the code guards twice): plant one that gets through both.

## Start here
1. Read this file. Run `mission road mission/tlats` and `mission ledger mission/tlats --verify`.
2. `git log --oneline -10` and `git status --short`.
