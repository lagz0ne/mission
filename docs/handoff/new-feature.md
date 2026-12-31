# Mission: new-feature

## Goal
Give operators one place in Mission to assign accounts to Paseo profiles and check how requests fare.
Keep agents as the human’s helpers under the existing Paseo model. Extend the login layer and CLIProxyAPI.

## Approved first release
After both reviews the human approved Q2 A on `mission/new-feature.build` at 2026-12-30 13:00 UTC.
- An operator explicitly maps each dedicated Codex doer profile to an account for its mission and role.
- Automatic balancing needs reliable capacity data. Claude, leads and reviewers stay on their current routes.
- Builders share one OS user and must trust each other. Profile selection does not isolate mutually untrusted builders.
- Approval covers code, isolated tests and shipping reviewed code. It excludes live setup, sign-ins and login moves.

## Done when
- The launcher works without access to private service files. Builders cannot read account data, assign routes or clear blocks.
- Two test profiles reach distinct test destinations through real CLIProxyAPI. Verify the receiving side, not just a prefix.
- Missing, denied or blocked routes send nothing upstream. A missing or full assigned profile refuses to start without fallback.
- Adding and removing a profile preserves unrelated Paseo entries. Ending an assignment invalidates it even after name reuse.
- Reassignment preserves the current stream and its original attribution. It changes the next request and leaves peers alone.
- Capture profile and account at admission. Count one request across internal retries. Separate local rejections from failures.
- A success, a rate limit, a failed stream and a local denial yield three forwarded, two failed and one rejected.
- Kit operators use `control stats` for the past 24 hours or seven days. Retain new counts for seven days.
- Show cancellations, incomplete and unknown outcomes separately. Exclude credentials, bodies and headers. Never infer capacity.
- Behavioral evidence, independent review (Astra high, then Fable high) and the shipped revision are recorded. Live use needs a separate decision.

# Handoff: mission/new-feature

Written 2026-12-30 by d3919e12-e786-4ed8-908d-e845f65e29ea. Repo: `.` on `m-new-feature`.
Mission page: `docs/handoff/new-feature.md` above. Leads so far: none before this lead. Do not resume prior leads.
Doer: d79efd0f-3c12-4fe8-bf09-fa82f5a0e206 (2026-12-31).
Reviewer: e79b73bc-9755-444f-adda-fd1263c4c56a (2026-12-31).
The human chose Opus high as doer. The human then said "Switch astra to fable": Fable high replaced Astra as reviewer.
The first doer, 6c4a2cb1, was stopped on 2026-12-31 when its account was full. The new one is also Opus high.
The Fable reviewer 52fbf4e2 was replaced for the same reason on 2026-12-31, by Fable high on another account.
Astra's review files are in the evidence folder named on leg block-state.

## Done
- Baseline routing and profile selection at `4bcfeafa935c59708ce962e8a227eec8e10b8471`. 125 tests passed with stand-ins.
- Isolate and block-state on main at `078d6216`. Astra passed isolate at `e5f4a90f`, Fable passed block-state at `3cd4ac52`. All 160 login tests and the build pass on main.
- Route on main at `9f4b74a8`. Fable passed `0f91a2d5` with the real CLIProxyAPI 8.1.40. 182 login tests and 11 real-proxy tests pass on main.
- Profiles-layer and stats on main at `5417df89`. Fable passed `ab75a1bc` and `802c844a`. 227 login tests and 16 real-proxy tests pass on main.

## In flight
Kit-fixes, with doer d79efd0f: the five low findings of the reviews of profiles-layer and stats.

## Next steps
1. Review and ship kit-fixes. The lead sets each leg back to next first, else the ship gate refuses the push.
2. profiles: strict starts in Mission. It waits on profile-cli, the human's answer to Q3.
3. ship: check all of "Done when" end to end.

## Waiting on the human
- Q3 on leg profile-cli: the new command `mission profile add|remove` and the refusal texts.

## Traps
- CLIProxyAPI asks outside hosts for versions of other tools at its start. Settle this before a live setup.
- Real power loss is untested. On a busy box about 50 repo tests hit their 5-second limit, on main too. Names are on leg block-state.
- A real second OS account and systemd remain untested. Run clear in the same service context as the layer.
- The old trial ended Dec 30 at 07:08 UTC per mission/mediator-2 login-layer-live. Its permission does not transfer.
- Live host, service owner and sign-in procedure are unknown. Confirm with the operator before proposing a live rollout.

## How
Use this mission worktree only. Use `bun test` and `bun scripts/build.ts`.
Follow `CLAUDE.md`. Before each ship run `git fetch` then `git rebase origin/main`. Review the resulting SHA.

## Start here
1. Read this page, the human notes and `mission road mission/new-feature --all`.
2. Run `mission ledger mission/new-feature --verify`. Address FAIL or DO first within approved scope.
3. Run `git log --oneline -10` and `git status --short`.
4. Confirm approval and the registered doer before assigning build work.
