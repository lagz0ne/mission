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
1. `bun run tla` checks every `tla/*.tla.ts` and exits 0. Each model has a mutation (a broken rule) that the runner
   shows fails with exit 12, so a pass is never empty.
2. Models cover the doer cap, claims, the road (legs), stream state and mail delivery, plus one app model picked
   after those. Each one imports the shipped code.
3. `docs/tla.md` lists for each model: its rules, bounds, what it leaves out, and the stats of the last run.
4. The runner is in the repo's checks and runs through `offload --host vibea2`.
5. Codex cross-reviews each leg's diff before it is done.

## Facts (probe 2026-12-22, outside the repo)
- tla 0.0.24 runs on Node 24 here; no Java on this host. A first run builds a runtime for "several seconds".
- A model importing `doerCapSays` from `server/core/pair.ts` (plain function, imports node:fs) passed
  "at most 2 doers write": 208 distinct states, 5 s. With the rule cut to "at most 1" it failed with a 4-step trace, exit 12.
- Exit 12 means an invariant was broken; 75 means no export could be checked. A skipped export prints a line: read them.
- Number parameters range over -3..3 only. Put boundary values in the types as literals (docs/limits).
- An async export runs as one step. To find a race, split it into one action per await.
- A Tinker op body checks when the model calls `op.run(deps, { input })` itself (exit 12 on a planted bug).
  Through `createScope().ready` and `live.run` it fails (TypeError, exit 14): no scope, capsules or exits in a model.
- Experiments (the human, 2026-12-22: "Let's experiment"; outside the repo, on shipped ops, each trace replayed in bun):
  - Parity: `doerCap` and `doerCapSays` agree on all 2,268 bounded inputs; a planted date bug fails.
  - Race: `paseo.hosts.load` can put a removed host back when its older answer lands after the remove's. Answers in
    order pass (97 states). Not confirmed on the live wire. The op ran unmodified: a promise that another action settles
    splits it at its await.
  - Exit witnesses: an input for each of the 5 exits of `push.device.enable`, and its throw path.
- tla-ts does not run `URL` (zod's url check needs a stand-in) nor `Date.parse` of a string that is no date.
- A stateless question: one ask a run (`if (last !== "") return;`), else tla-ts 0.0.24 can end in an internal error.
- Unknown: whether vibea2 has Node for offload runs. Check in leg t0.

## Next steps
1. Wait for the human's yes on ask-build (the road, the dependency, extracting plain functions).
2. t0: pin `tla` exactly as a devDependency, write `scripts/tla.ts` (runs each model and its mutation), move the
   doer-cap model in, and settle both unknowns.
3. Then claims, road, streams, mail, app-pick, wire-in, end, in that order.

## Traps
- A pass only holds within the bounds. Never narrow a type or weaken a rule to make a run pass.
- No home paths or host names in the repo: models import by relative path.

## Start here
1. Read this file. Run `mission road mission/tlats` and `mission ledger mission/tlats --verify`.
2. `git log --oneline -10` and `git status --short`.
