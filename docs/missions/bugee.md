# Mission: bugee

Goal: Kill Mission's bugs, round after round. Each bug is found, shown by a test that fails, fixed, checked and
shipped. Subagents do the fixes side by side; the lead triages, checks each diff and asks the human what is theirs
to decide.

Asked by the human, 2026-12-14: "continously kill bugs for mission. Make use of multiple sugagents to kill bug while
mediating with human."
Agreed by the human, 2026-12-14: "yes to all asks" (the page, the round 1 picks, worktrees for project mission).

State: round 1 (2026-12-14). Picks agreed: see the `ask-picks` leg.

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

## Done when (each round)
1. Each bug of the round is a leg: done (sha and a regression test that failed before the fix), sent to its
   owner (with the answer), or cut with the human's yes.
2. The checks on main pass, or each failure is a bug leg.
3. `docs/handoff/bugee.md` is current.
The mission has no last round; it stops when the human retires it.

## Out
- Features, redesigns, speed work with no bug. Those are other missions.

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test or a commit. The
  repo is public.
- Change another lead's claimed files without its yes, or `git add -A`.
- Run the full checks straight on the shared box: offload only.
- Change the live tools (`~/.local/bin`, `~/.claude/settings.json`) without Duke's yes.
