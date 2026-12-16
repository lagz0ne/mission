# Mission: command-batched-mission

Goal: Find out what the human's advice to batch is worth. On 2026-12-15 the human told leads to stop the tool-call
spam: plan first, then run the work as one bash script that can resume (step markers, logs, no rerun of done steps).
This mission measures what that advice changed, round after round, and says where it pays, where it does not, and
what to tune. Code Mode (REPL scripts, since 11-29) is the background, not the subject: every lead had it before
the advice.

Agreed by the human, 2026-12-16: one round on app ships, then retire.
Asked by the human, 2026-12-16: "we asked some missions to batch commands to reduce the toolcall spam, might check
what's the value of that."

State: one round, then retire (the human, 2026-12-16: "One round on app ships (time, tool calls, resumed vs
rerun), then retire"). The early look (24 h before and after the advice, 5 leads) is on the road's leg `early`.
Round 1 measures mission/app's ships before and after the advice: wall time, model calls and tool calls per ship,
and each failed step: resumed or rerun from the start.

## The asks so far (what is measured)
- 2026-12-15 05:48 UTC, the same message to 5 leads: mission/new-new, mission/app, create/design-from-app,
  create/codex-backend, create/zero-issues.
- 2026-12-15, mission/new-new: "don't spam tool call ... write a bash script for the work ... the goal is for
  speed and accuracy, and surely token reduction" (after a ship took 52 min over many small calls).
- 2026-12-15, mission/app: the same ask; its ships go through one ship script (sync, checks, commit, push, deploy).
- 2026-12-16, work/perf: one offload run per check round, at most 2 at once across a lead and its subagents.
- Background, not measured as an ask: the global rule of 11-29, "In Code Mode, one script per decision".
- Leads started after 12-15 read the advice from the shared memory, so they are no clean control.
Round 1 confirms this list from the ledgers and transcripts and adds what it misses.

## What "value" means here
Prior art: Anthropic's "Code execution with MCP" and the CodeAct paper claim fewer model round trips and fewer
tokens when an agent writes code that runs many steps; the 11-29 Code Mode audit is our own first look. We test
that claim on our own leads, per unit of work, not per hour:
- Cost: model round trips (each re-reads the whole context), tokens (cache read, cache write, output).
- Speed: wall and active time per commit, per ship, per done leg.
- Accuracy: failed ships, red checks, reruns of the same step, reverts, tool errors.
- Load: offload runs and their wait (the shared slots).
- Side costs: a failed script that hides which step failed, long scripts that stall a turn, rules the human had
  to repeat.
Method: before and after each ask, for each lead that got it, with leads that did not get it as the control
(interrupted time series with a control group). Confounders are named in each report: the kind of work, the
model, compactions, the box's load. Numbers on a shared box are rough; a speed claim uses the bench script in
this repo (median of N runs).

## Where the data comes from
1. The session transcripts of each lead and its subagents (the copies the hub's session learning keeps; the
   path is in the config file, never in the repo) and the per-session signals file it writes.
2. The mission ledgers and roads: streams, done legs, ships with their sha.
3. git log of the repo: commits per lead.
4. The offload log: runs, waits, slots.
5. The human: a "From the reporter" message or the chat. Goes first.

## Each round
A round is a leg `r<N>` on the road with its legs under it (--under).
- Where the work comes from: new transcripts and ledger lines since the last round, a new batching ask to any
  lead, a question from the human or another lead.
- What one round does:
  1. Collect: the new sessions and ledger lines, by a script (round 1 used throwaway scripts in the work dir, not
     in this repo, since the mission ends after one round).
  2. Measure: the metrics above, per lead, before and after each ask, and the controls.
  3. Look: read the 3 worst and 3 best stretches by hand (a number alone can lie: one long script that failed
     and was rerun counts as one call).
  4. Advise: what to keep, drop or tune (a rule, a script template such as a ship script, an offload limit).
     A change to another lead's way of work goes to that lead by mission send; a change to a global rule or
     memory goes to the human as an ask, with the numbers.
- How a round reports: the road, then one card: the metrics before and after (a chart), the verdict per ask
  (pays, no change, costs), the confounders, the advice. A finding that does not change a number is a `found:`
  note on the round, so the next round can compare.
- Cadence: a round each day while leads are live, or at once after a new batching ask. A quiet day is a short
  round: the same numbers, one line.

## What goes to the human
- This page (the yes starts round 1).
- A change to a global rule (`~/.claude/CLAUDE.md`), a memory or the lead rules, with the numbers that back it.
- An ask to batch for a lead that did not get it.

## Out
- Speed work on the app or the CLI itself: other missions (mission/no-more-bugs, work/perf).
- Changing how Paseo or Claude Code count or show tool calls.

## Must not
- Write a session text, a prompt, a secret, a host name, a home path, a user name or an email in the repo. The
  repo is public. Raw numbers and reports with session text stay in the work dir outside the repo.
- Change another lead's files, rules or memory: send it the advice.
- Run heavy reads of the transcripts on the shared box without `ionice -c3 nice -n19`; no wide scans of home.
- Change the live tools (`~/.local/bin`, `~/.claude/settings.json`) without Duke's yes.
