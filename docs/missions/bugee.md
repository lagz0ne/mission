# Mission: bugee

Goal: Kill Mission's bugs, round after round. Each bug is found, shown by a test that fails, fixed, checked and
shipped. Subagents do the fixes side by side; the lead triages, checks each diff and asks the human what is theirs
to decide.

Asked by the human, 2026-12-14: "continously kill bugs for mission. Make use of multiple sugagents to kill bug while
mediating with human."
Agreed by the human, 2026-12-14: "yes to all asks" (the page, the round 1 picks, worktrees for project mission).

State: a long run (the human, 2026-12-16: "never end, long run. We will not stop just because we don't have bugs").
The ledger says `run: long`; the road ends in its rounds. Round 1 was 2026-12-14; see the road for the round on now.

Mode: mediator (2026-12-21, the human's word through mission/mediator-2).
Doer: cdca835b-2ddf-43f0-bedc-b04b99187e0b (2026-12-21)

## Where bugs come from
1. The human: a "From the reporter" message or the chat. Goes first.
2. Other leads: `mission send mission/bugee "bug: <what, repro>"`.
3. The checks on main, at the start of each round, through offload: root `bun test` and `tsc --noEmit`; in
   `app/`: `bun run check:plain` (tinker check), `check:style`, `build`.
4. The hosted app: its user service log (crashes, error lines).
5. Issues on the GitHub repo (0 open on 2026-12-14).

## Found at the start (2026-12-14)
- The hosted app fails to start at boot: `EADDRNOTAVAIL` on listen, 5 tries in 30 s (12-13). Its listen address
  is a bridge that is not up yet. The service's restart brings it up later. The unit is the hub's.
- The hosted app ends with status 1 on each stop or restart (16 times in 48 h): SIGTERM is not a clean exit.
- The baseline checks: running; results go on leg `intake`.

## How a bug is killed
1. Triage. One leg per bug, `b-<slug>`, under its round: severity (P0 broken or data lost, P1 wrong, P2 rough
   edge), source, files, and a `found:` note with the evidence.
2. Owner. `mission who <files>`. Files a live lead claims (today mission/app claims most of `app/src`): send it
   the bug with the repro; fix it here only when that lead says yes or hands it over. A bug in Tinker goes upstream
   to the tinkered repo with a probe repro. A bug in the machine (a service unit, the proxy) goes to the hub (hubq).
3. Fix. One subagent per bug, each in its own git worktree, at most 3 at a time, never two on the same files.
   Each one writes a test that fails first, fixes, runs the checks through offload and returns its diff.
4. Check. The lead reads each diff, runs the checks on main with it, and asks a fresh Fable agent for a
   cross-review (codex has no login here). Only then is the leg done.
5. Ship. One small commit per bug on main, only its own files; push. An app fix is built, the hosted app restarted,
   and its live commit checked (continuous deploy, as for mission/app).
6. Report. The road after each round. A question to the human is an ask leg, with a pick.

## What goes to the human
- Which bug first, when that is not plain (default: the human's bugs, then P0, P1, P2).
- "Is this a bug?" when the fix changes what a user sees or a design choice.
- A fix that changes the bash CLI's commands or output (Duke's yes, in the handoff file).
- Cutting a bug (won't fix).

## Each round
A round is a leg `r<N>` on the road with its bug legs under it (--under).
- Where the work comes from: the list in "Where bugs come from", plus the hunts below.
- What one round does: triage what came in, kill each bug as in "How a bug is killed", then run the hunts.
- The hunts (they run even when no bug is reported, so a quiet round still looks):
  1. The live sweep after each mission/app ship (b-watch): layout shift, console, what a reader sees move.
  2. The health run (`scripts/health.ts`): memory, leaks and disk of Paseo and Mission against limits.
  3. A soak of the live app (heap after gc, records per second) and the checks on main through offload.
  A hunt that finds something opens a bug leg; one that finds nothing is a `found:` note on the round with its
  numbers, so the next round can compare.
- How a round reports: the road, the news (shipped with sha and live build, found, asks), one end line.
- A round closes when each of its legs is done, sent to its owner or cut with the human's yes, the checks on main
  pass (or each failure is a bug leg), and `docs/handoff/bugee.md` is current. The next round opens at once.
- When nothing is in flight, a heartbeat wakes the lead to start the next hunt. Running out of bugs is not a
  reason to stop; only the human retiring the mission stops it.

## Out
- Features, redesigns, speed work with no bug. Those are other missions.
- Speed budgets, the unexpected (log errors, screen vs ledger data, flaky tests) and UX walked by real tasks:
  mission/no-more-bugs (agreed with its lead, 2026-12-16). A bug found in the other's part is sent over.

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test or a commit. The
  repo is public.
- Change another lead's claimed files without its yes, or `git add -A`.
- Run the full checks straight on the shared box: offload only.
- Change the live tools (`~/.local/bin`, `~/.claude/settings.json`) without Duke's yes.
