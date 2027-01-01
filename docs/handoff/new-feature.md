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
- Behavioral evidence, independent review by the reviewer the human set at the time (first Astra then Fable, later one of them) and the shipped revision are recorded. Live use needs a separate decision.

# Handoff: mission/new-feature

Written 2026-12-30 by d3919e12-e786-4ed8-908d-e845f65e29ea. Repo: `.` on `m-new-feature`.
Mission page: `docs/handoff/new-feature.md` above. Leads so far: none before this lead. Do not resume prior leads.
Doer: 97b956cf-87c4-45a4-b906-258f5bc319a5 (2027-01-01).
Reviewer: 19dcf41a-65ee-4f7f-9336-1c1f1d0cccef (2027-01-01).
The human chose Opus high as doer. The human then said "Switch astra to fable": Fable high replaced Astra as reviewer.
The first doer, 6c4a2cb1, was stopped on 2026-12-31 when its account was full. The new one is also Opus high.
The Fable reviewer 52fbf4e2 was replaced for the same reason on 2026-12-31, by Fable high on another account.
The human changed the setup on 2027-01-01 about 02:23 UTC, in the mission Project chat: "Use this setup for now - lead opus - pm astra - doers sonnet - reviewer astra".
So the Opus doer d79efd0f was stopped on 2027-01-01 and a Sonnet doer, high, builds leg profiles. An Astra reviewer, high, replaced the Fable one the same day.
Astra's review files are in the evidence folder named on leg block-state.

## Done
- Baseline routing and profile selection at `4bcfeafa935c59708ce962e8a227eec8e10b8471`. 125 tests passed with stand-ins.
- Isolate and block-state on main at `078d6216`. Astra passed isolate at `e5f4a90f`, Fable passed block-state at `3cd4ac52`. All 160 login tests and the build pass on main.
- Route on main at `9f4b74a8`. Fable passed `0f91a2d5` with the real CLIProxyAPI 8.1.40. 182 login tests and 11 real-proxy tests pass on main.
- Profiles-layer and stats on main at `5417df89`. Fable passed `ab75a1bc` and `802c844a`. 227 login tests and 16 real-proxy tests pass on main.
- Kit-fixes on main at `24d9bd57`. Fable passed `e34d2c99`. 238 login tests and 16 real-proxy tests pass on main.
- Profiles on main at `08ed138d`. Astra passed it. Whole suite on `ad11a60e`: app 1393 pass; root 4171 pass, 2 fail, 1 skip. The two were fixed in the test-only `08ed138d`. 151 landing tests pass on main.
- Ship: nine of ten "Done when" lines are proven in isolation on `08ed138d`: 41 of 41 checks in one joined run, 255 login tests, 151 profile tests. The review line holds after the human's reviewer changes: each build leg has one pass, by Astra or Fable. Table: evidence folder `new-feature-ship-proof`.
- Not proven: a real Paseo daemon, real accounts and provider hosts, a second OS account, systemd, seven real days of records.

## In flight
Nothing. Live use needs a separate decision of the human.

## Next steps
1. After each review pass the lead sets the leg back to next first, else the ship gate refuses the push.
2. All legs are done. The human retires the mission or gives new work.

## Waiting on the human
Nothing.

## Q5 answered: judge by risk
Said in the lead's chat, 2027-01-01 22:25 UTC: "Don't be pedantic, focus on what's the risk. If the risk is low and having a fallback and recoverable, jtrade off can be made"
- The lead applied this as C: ship the work of `a86055cf` and leave the three rare refusal messages as they are. In those tests the files survived, the place was freed and a retry worked.
- The older fault on main (a lost run reply and a failed retry free the starting place) goes to the project manager. This work does not make it worse.
- For later reviews: return a leg for lost work, a wrong account, a fallback, a second doer caused by this work, or a break for starts without a profile. Write down rare faults that a retry repairs and go on.

## Q4 answered: the simpler profile check
Brought by mission/reporter, 2027-01-01 14:52 UTC: "mission/new-feature.profiles-plan Q4: Go with A — Simplify. My weights: Simplicity 6, Account restrictions 1, Speed to ship 3."
- There is no record of which agent may open a profile. A profile opens for a doer whose tag and mission match the live assignment.
- A late refusal leaves its worktree and names it. Nothing is deleted.
- Accepted: an agent with copied doer tags can use the assigned account. A doer moved off a profile can be moved back.
- Not accepted: a fallback to another account, an old doer on a name that now belongs to another mission, agents that run `mission profile`.
- Astra returned profiles at `98826df8` and `259042fb`. The reports are in the evidence folders named on the legs.

## Yes of the human for new CLI text
Brought by mission/reporter, 2027-01-01 09:17 UTC: "mission/new-feature Q3: A. Approve mission profile add|remove and the new refusal texts."
This is the yes that `CLAUDE.md` asks for. It covers the command and texts shown on leg profile-cli, and no other CLI change.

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
