# Handoff: road-loop

Repo: this repo. Mission page: `docs/missions/road-loop.md`. Lead gen 1 (2026-12-02), the lead of mission/bin before.
Read `mission road mission/road-loop` and `mission ledger mission/road-loop --verify` first.

## Goal
One leg per fresh session: every fact the next session needs lives in the leg (its notes), not in the context.

## End (2026-12-11)
The human said yes to ending the mission (ask-end, 12-11). Done when 1-6 were each rerun as a ledger stream, dw.1 to dw.6, and all pass.
Fable cross-reviewed them: no blockers, but these limits stay:
- 3: `leg show` takes 30 ms median and is about 1100 rough tokens. This was timed with a script outside the repo; the bench numbers are under show below.
- 4: $ a call was measured only at the proof. The two rules lines rest on the context breakdown (tool output is the largest share), not on a shown gain.
- 5: the static compaction text was tried once by hand, with no clear gain, so there is no `mission compact`. The now-leg card after a compaction comes from the live hook lead-ledger.sh, which is not in this repo and has no test here. `test/hooks.test.ts` covers only the plugin's road, ledger and rules.
- 6: one proof day against one 400k day (zero-issues): 11 notes against 0 and $3.67 against $3.97 a leg, but $ a call was 4% higher and 10 legs were done against 22.
The mission also built and turned on the mission worktrees (MT2, MT4, MT6, MT7, MT8 of create's spec T1502), live 12-11 06:01. See worktrees below.
The open idea is the dev ports of a worktree in `mission status`. It is a change to the output, so it needs the human's yes.

## Done
- Starts from the Tinker binary of mission/bin (`docs/handoff/bin.md`), installed as `mission`.
- note (fb1ebc5, e2dd520): `mission note <p/s> <leg> "<text>"`. At most 1000 signs; refused on a cut leg, an unknown leg,
  a text of blanks or invisible signs, another mission's ledger. The bash CLI reads ledgers with notes the same.
- Golden of new commands: `test/loop-cases.ts`, recorded from the app by `bun scripts/golden-record-loop.ts` into
  `test/golden-loop/` (read by hand); steps marked bash: true also run with `mission.bash` and must print the same.
  Approved output changes of old commands (the usage line) live in `test/golden-delta.ts`; the bash golden files stay.
- show (e2dd520, 6cb4957): `mission leg show <p/s> <leg> [--all]`, 22 ms (bench, median of 10), at most 2000 rough
  tokens (4 ASCII signs or 1 other sign a token): goal cut to 600 signs, streams give way, notes keep up to 1000 tokens.
  The life of a leg (a name used again after a cut starts a new one) and "notes since now" come from the op
  `ledger.legSpan`, by line order, not by time; the gate uses it. Bench: `--extra "<command words>"` times a new command.
- The binary with note and leg show is installed (06:36, 6cb4957; way back: `bun scripts/switch.ts back`). No gate in it yet.

- measure (8c011c0, 6a6df50): `bun scripts/measure-context.ts <transcript.jsonl> [--done <ledger.jsonl>]` measures a lead session.
  15 lead sessions, 5 heavy (4-13 compactions): average context per call 214k; about 1.6 legs a compaction;
  few files read again after a compaction (37 in 47); tool output 3583k > scripts 1502k > thinking 738k > text 220k
  rough tokens; 156 images. Outputs over 5k tokens are 4-23% of output. (The earlier "half is my own scripts"
  was wrong: calls inside a code-mode script are isVirtual lines, not context.)
- gate (10bdc8c, bcb5f81): `leg <leg> done` prints one hint line when the leg has no note since it last went now in
  this life (`legSpan.sinceNow`, counted with the done line; `DONE_HINT` in src/mission/texts.ts); it never refuses.
  Only the binary (src/mission); server/core (the plugin) has no notes at all. The golden delta adds the hint to the
  bash goldens of `leg ... done` (bash has no notes). Cross-reviewed (3 findings fixed in bcb5f81). Installed bcb5f81.
- rules (2476592, 8a61b23): two lines in the lead rules (`RULES_NOTES` in src/mission/texts.ts): notes on the leg and leg
  show after a compaction; small results, scripts by path, edits. The golden delta adds them (stdout and the Paseo
  prompts). The plugin (server/core) keeps the old rules: it has no note. lead-ledger.sh prints the binary's rules after
  a compaction, so leads get them there too. Cross-reviewed (1 nit fixed in 8a61b23). Installed 8a61b23.
- compact-test (12-02 14:46): the static text (on the leg's ask line in the ledger) sent as /compact to a Paseo fork of
  the lead session. Summary 20% smaller (12960 vs 16121 signs), no file contents, errors kept with their text; the plain
  compaction also kept the now leg, streams, the human's words and shas. One sample. Numbers in the leg's note.
- compact and context: cut (the human's no, 12-02 ~17:00). They come back only if proof shows compactions lose facts.
- proof tool (44c2445, e820f9d): measure-context gives $ a call (list prices; Opus 5.5 fast mode 2x; Haiku over 100k
  unpriced) and `--since/--until <iso with Z>`. Checked against cost-state lines: 3.68 vs 3.83 $. Cross-reviewed (5 fixed).
- note-kinds code (12-04): `leg <x> now` prints the 2 newest notes of the leg's life; `leg show <p/s>` with no leg is the card
  of the leg that went now last; kind words (human:, decided:, dead end:, found:, evidence:) in the rules and the done
  hint; telemetry logs leg-show and note with leg, state, reader (own, other-lead, reporter, agent, none) and via (cmd,
  hook); `bun scripts/notes-read.ts <transcript>...` counts showings and used marks. A subagent of a lead counts as the
  lead. Bench (rough): leg show 47 ms, same as the old bin.
- proof (12-03 17:10): create/zero-issues 12-02 17:00 to 12-03 17:00 UTC vs its 400k day 12-01 05:00 to 12-02 05:00:
  $0.0797 vs $0.0768 a call, context avg 200k vs 205k, 5 vs 10 compactions, 10 vs 22 legs done, $3.67 vs $3.97 a leg,
  11 notes vs 0 (8 of 10 legs done had a note). Half the activity of the base day; one mission, one day: no gain in $ a
  call or context shown, notes used. The lead resumed at 04:04 into a new transcript that holds the whole window (measure
  that one, not the old one). Notes are used by 6 other leads (61 notes by 12-03 02:47), leg show by 4.

- lifecycle (12-08, 5b54d98 0cfb45c): `bun scripts/lifecycle-check.ts [--json]`, read-only, exit 1 on a fail: one
  live lead, each lead its own gen, Paseo and the ledger agree on retired (a lead that wrote the ledger after a retire,
  ran_by too, began after it), closed leads, no claims with no lead. Fixes: start, new, reporter and adopt take gen =
  highest gen of any lead (archived too, whole numbers only) + 1, prev = the newest by createdAt; retire archives every
  lead first and writes the ledger last (a failed archive writes nothing). Goldens: `lifecycleFix` in test/golden-delta.ts.
- what-to-note L-cut (12-08, cb010e7): the rules add the how: kind. When the last open leg goes done (or `leg end now`),
  leg prints the Done-when review: each item of the page with the last result of its stream dw.<n>; only a behavior run
  counts as proven (proxy and git state show ✔?); `ledger --verify` runs closed dw checks too, as written (no bash
  escaping). retire warns when the head of the page says State: open, or has no State line. No review for a reporter.
- Fable (12-08): round 1 15 findings, round 2 8, then a confirm pass: all good (1988d5e a90266c b8216db). Its files:
  fable-r1.md, fable-r2.md, fable-r2b.md in the work tmp folder 2026-12-08-100x-skill. Tests: 404 pass (offload).

## How
- Lifecycle check: `bun scripts/lifecycle-check.ts` (defaults to the live ledgers and agent records; read-only).
- Golden of a new command: `bun scripts/golden-record-loop.ts "<case name>"`, then read the diff by hand.
- One golden case: `GOLDEN_ONLY="<case name>" bun test test/tinker/golden.test.ts`. Full suite: `offload -- bun test`.

## Design (leg design, 2026-12-02)
Prior art, and what this mission takes from each:
- Ralph loop (G. Huntley, 2025): a new agent process with an empty context on every pass; state lives only in files
  (fix_plan.md, AGENT.md, git); "one thing per loop"; no compaction. Taken: one leg per session, state in the ledger.
- Anthropic, "Effective harnesses for long-running agents" (2025-11): each session starts fresh and reads a progress
  file, the feature list and git log; it works on one feature, then writes progress and commits. Taken: the leg card is
  the progress file of one leg; the done gate is the "write progress before you stop" step.
- Claude Code Stop hook (`decision: block` with a reason): the way to ask a lead for notes before it may stop.
Shapes:
- A note is a ledger line `{"t","by","kind":"note","leg","text"}`. It has no `stream`, so stream and road readers
  (and the bash CLI kept as the way back) pass over it. The writer must be the mission's lead (as open/log/close).
- Gate: `leg <leg> done` needs a note on that leg after the leg's last `now` line (any note, when it never was now).
  The refusal says what to run: `mission note <p/s> <leg> "..."`.
- Card (`mission leg show <p/s> <leg>`): the leg's text (the goal), state and since when, place on the road, the notes
  (newest kept when the card would pass 2k tokens: about 8000 characters), the streams on the leg with their check and
  last result.
- Restart: the Stop hook of a lead, after a turn in which one of its legs went done and the road has a leg to do,
  starts a sender apart (as telemetry does) that archives this lead and starts a fresh one, gen + 1, whose prompt is
  the rules, `mission road` and `mission leg show` of the now leg (or of the first next leg, to set now). Safety: at
  200k context inside one leg the hook blocks once with "write notes", then restarts the same way.

## In flight
- 12-11: recall live 03:37 (binary from 90d1e08; `switch.ts back` goes to the bash CLI, 53cd35b would need a rebuild).
  page-six shipped: create e4082a57e (T1504), the Assumes line plus the retired leads' Lead line. worktrees (next): the
  reply to create lead 6368941 sent 03:36 lists 9 points; start, --check, claims, retire and status assume the one main
  folder (lead-cmds.ts:57, ledger-cmds.ts:25, missionPage, claims.ts:86, lead-cmds.ts:273). Build once the spec
  settles path and branch, where checks run, and which copy of handoff and page is the truth.
- 12-11 later: worktrees built (not live): f51c917 (MT1, MT2 check folder, MT3, MT5 retire guard; Fable 3 rounds, all
  fixed) and d7263cc (MT4: who inside a worktree). Agreed with create lead 6368941: branches m-<slug> and t-<task>,
  setup `bun install --frozen-lockfile`, live when m: throughput (cc5bd65) says ship.sh ships from a worktree, then the
  human's yes, then config worktrees.create + the switch, all missions at once. Duke's yes 12-11 05:01 on the new CLI
  texts of MT2 (proof once landed), MT6 (status line), MT7 (mission worktree command), MT8 (rules line), as drafted in
  work tmp wt-texts.md; no changes. Built: 8e8689a (MT4 fixes), e666301 (the four texts), c0eb5ac (Fable round 2).
  Differs from the spec, to tell create's lead: MT2 counts a worktree only behind origin/main as landed (the spec
  said 0 behind); MT7 moves no tag at once: mission worktree writes "worktree made: <dir> on <branch>; ...", the live
  lead keeps its folder until it retires, and the next start takes the worktree (its old workspace is archived by
  retire as before). LIVE 12-11 06:01 (the human's yes): config worktrees.create (setup bun install --frozen-lockfile;
  backup config.json.bak.wt-20261211), bin built from 40880da, switch.ts to. Undo: take the worktrees line out of the
  config (switch.ts back goes to the bash CLI). m: throughput told: mission start makes the worktree, spawn.sh calls it.
  Push waits on mission/app's word (its 4 commits are on the same main). Subagents: no rule (the
  human 12-11); depth 1 in settings.json is the guard; 7-day use in work tmp agents-research/.
- note-kinds: live since 12-04 04:29 UTC (bin 12fc83a via switch.ts, the human's yes). ~/.local/bin/lead-ledger.sh prints
  the now leg's card after a compaction (leads only, `MISSION_VIA=hook`, 5 s, if-form; backup in the work tmp folder).
  Measured 12-05 04:35 (notes-read on 12 lead transcripts, 24 h): 22 showings (hook 14, leg show 5, leg now 3) vs the
  baseline's 17 in ~46 h; 6 empty (27%, was 53%); 9 of 16 with marks used in the next 20 calls (was 5 of 8), 5 fresh (was 2).
  88 of 135 new notes start with a kind word. Open: Victoria counts 46 hook showings, the transcripts 14 (not explained).
- end (now): Done when 1-6 checked 12-04 06:52 (tests 380 pass; 453 cards, none over 2k tokens, max 1903; leg show 35 ms
  median, slowest 48). Cold-start test 12-05 00:41 (the human's yes): 3 done legs of 3 missions, 5 questions each from what
  the lead used in the next 24 h, a fresh agent with only the card: 4 right, 2 part, 9 missing, 0 wrong. Every miss was
  known during the leg and not noted; misses are how-to commands (5 of 6) and ids or decisions (4 of 9). Raw files in the
  work tmp folder (cold/). Retest (the human's "A"; the session-only cron was lost, run by hand 12-07 11:40) by
  cold/procedure.md on 3 legs done after the kind words, nearly all notes with kind words: card only 1 right, 1 part,
  13 missing of 15; card + handoff 2 right, 5 part, 8 missing; 9 of 15 never noted anywhere (3 are repo how-tos the
  repo's CLAUDE.md holds). Kind words changed labels, not what gets noted. Raw files: cold/retest/.
- what-to-note and lifecycle: done 12-08 (see Done). Fable round 3 (12-08 07:5x): the 2 deferred findings and 10 more
  fixed (smoke/e2e parsed as a command; retire run again keeps the files of leads already archived; dw by words),
  confirm pass all good (work tmp fable-r3.md, fable-r3b.md). Installed 12-08 08:13 (the human's yes; binary from
  e0e874a; back: `bun scripts/switch.ts back`). Leg six built 12-08 (53cd35b): --waits, "shapes:" and
  "asked Nd ago" on the road, the question again when a waiting leg starts, the question rule, the Stop block asks for
  the road alone; both cores. Fable: design rework then ready, code fix first then all good; offload 418 pass. The live
  Stop hook is ~/.local/bin/lead-budget.mjs, so the Stop text reaches leads only with six-live. six-live done 12-08 11:27
  (the human's yes): binary from 53cd35b switched in; lead-budget.mjs line 63 now asks for the road (or only the end
  line) and says not to send the report again, as server/core/hooks.ts; backup in work tmp (lead-budget.mjs.bak-2026-12-08;
  way back: copy it over). Tested in a fake home: both branches, and no block on a good report. Next: end.
  Deferred, known: dw.<n> by position on the page (the stream's text shows under its item); a retire run again after a
  half archive loses lead 1's dirty files; BEHAVIOR (src/mission/ledger.ts) takes the bare words smoke and e2e.
- recall: built 12-09 (fe2c1ec), the human's word 12-09; Fable 5 findings fixed, confirm all good; 422 pass. Not live:
  recall-live waits on ask-recall-live. Known nit: mission card shows the last 6 notes of a leg.
- observe: done 12-09 12:05 (24.6 h of leg six live, scan-observe.cjs in work tmp, stream observe.scan closed).
  --waits on 13 legs in 3 missions (create/mcp 10, create/policy-service 1, easel/site 2); 7 waiting legs started, 6
  after their ask was answered, 1 while open (create/mcp d7-run-card: the lead set the ask again 1 s before, the
  human said yes 9 min later). Asks set again 10 of 28 legs (45% in the 6 days before). Notes with a kind word 90%
  (42%). 10 Stop blocks, all no road; all 10 replies were the road and the end line only. design-from-app still joins
  two end lines (old habit). Weak and not touched by leg six: asks with a cost 41% -> 34%, behavior checks 41% -> 32%.
  Figures by compare-windows2.cjs (ledgers) and VictoriaLogs service=mission; peek-stop2.cjs reads big transcripts.
- 2026-12-04 ~06:35, inbox: cut by the human ("if we are doing the queue already, then not need"): a lead's send queues.

## Decisions of the human (a change needs a new yes here)
- 2026-12-08 11:1x, six-live: "yes, make leg six live": the binary from 53cd35b, and the road-only Stop text in the
  live hook lead-budget.mjs (a live tool, outside the repo).
- 2026-12-02: the mission and its page (Done when 1-6). New commands `note` and `leg show`, and the gate on
  `leg ... done`, have the yes: they change the commands and output of the frozen bash CLI on purpose.
- Same rules as mission/bin: bench every change (median of 10), telemetry through the spool, golden cases, atomic
  commits, a cross-review before done.

- 2026-12-02 09:39, ask-window: "400 is fine". Leads keep the 400k window: no env in spawnLead, no config key.
  Next after gate: the small-scripts rule (its text needs a yes: leg rules is ask), then compact-test by hand.
- 2026-12-02 10:45, rules: "Yes" to the two lines as written on the road (note and leg show; small results and scripts).
- 2026-12-02 14:42, compact-test: "Can do compact via paseo, try after fork": the test runs on a fork, not the lead.
- 2026-12-02 ~17:00, compact (via his helper): "A, no. Cut compact and context; go to proof." compact comes back only if
  proof shows compactions lose facts.
- 2026-12-04 ~04:00, note-kinds: "1+2+3": push the notes (compact hook card, leg <x> now prints its notes), track
  shown and used (telemetry leg/reader/via, scripts/notes-read.ts), kind words in the rules. The yes covers
  lead-ledger.sh and the new output of leg <x> now, leg show with no leg, the rules and the done hint.
- 2026-12-04, rules (Duke, from smith): "remove that from mission … that make the mission to be genui specific … advice to
  use visual tool if available". The binary's rules name no tool: the reporter's ui-block line becomes a visual-tool
  line, and a lead gains one visual-tool line after the Stop hook line. The plugin (server/core) keeps its rules.
- 2026-12-04, rules (Duke): a report showed as escaped text (easel/embed 02:56: road opened with ````, closed with ```).
  The road (lead) and the board (reporter) now go "in a code block that opens and closes with three backticks".

- 2026-12-08 ~05:35, lifecycle and what-to-note: "go for 2 rounds with fable till we got all good": the yes for the text
  and behavior changes of lifecycle A and the L-cut (gen, retire order, how:, the Done-when review, the State warning).
- 2026-12-08 ~05:50: "even way better if those check can turn onto code so that won't be judgement per turn": a
  Done-when item is proven by the check of stream dw.<n>, run by the tool, not by the lead's word.
- 2026-12-08 ~07:42: "Fix all 7 open findings" (of the Fable card): the yes for these output changes: smoke and e2e
  count as behavior only as the command that runs (a check "echo smoke; ..." is a proxy now; test/golden-delta.ts
  smokeWord and proxied record it); the review matches item and dw stream by words ("? dw.n names another item",
  "(the item moved: its stream is dw.k)", "matches no item on the page"); one more line in REVIEW_HINT.
- 2026-12-08 08:24: "yes to all three: build leg six": the Stop block text in the core, --waits with the road's
  "shapes:" and "asked Nd ago", the question rule (two clauses, no six note).
- 2026-12-09 12:5x: "tell-policy: cut. page-six: yes, new pages only." (page-six: how it ships is ask-page-ship.)
- 2026-12-09 ~13:2x, recall: "when putting for human feedback, some contexts would be good, brief but recallable, and with
  corresponding supplementary unit like code, design, visual": the yes for the recall line in the lead rules, Context and
  See in the card frame, the notes of the leg in mission card, and the reporter line (fe2c1ec).
- 2026-12-11 03:3x, by the form: ask-recall-live "Go ahead now" (also yes 12-10, that turn was stopped before any step);
  ask-page-ship "Ship both lines now, before the move"; ask-wt-reply "Send the reply as drafted".
- 2026-12-11, from create lead 6368941 (the human's decision): create moves to one git worktree per mission; a ship
  takes the mission's commits; nobody edits the main create folder; all missions move at once. Spec: create
  docs/specs/mission-worktrees.md (T1502).
- 2026-12-11 ~11:5x, Claims in worktrees: "Yes: make claims a notice in worktree mode (no refusal), add the git-based
  overlap check, update the lead rule text". A claim refuses only when the other live mission works in the same
  checkout; across checkouts it is claimed, with a line that names the other mission and "Agree on the approach".
  claim and who also read git: each live mission's worktree, the files it changes that origin/main lacks (since the
  merge base and still not as on origin/main, so a squash ship counts; renames as both paths; new files), side by side,
  with --no-optional-locks, before the claims lock. A worktree git cannot read is said, never shown as free. who with
  no argument lists each file a worktree changes that another live mission changes or claims. The lead rules of a
  mission with a worktree say so; the shared-checkout rules and the bash goldens stay as they were. Cross-reviewed by
  Fable (codex has no login): 7 findings fixed, tests added for each. Cost: who in create (6 worktrees) 58 -> 187 ms
  (bench, median of 10, rough on a shared box; the old column is the installed compiled bin, the new one runs from
  source, which alone adds about 16 ms). Limit: a live mission in the main folder shows only by its claims.
  Installed 12-11 12:19 UTC (the human's yes; bin built from 3dbadbc, switch.ts to; sha256 of ~/.local/bin/mission is the
  build's). Back: `bun scripts/switch.ts back` goes to the bash CLI; an earlier bin needs a rebuild of its sha.
- 2026-12-25, Claims and locks: a walk of the commands (`tinker walk`) found five faults, and the human chose "All five".
  Locks: `open`, `log`, `close` and `retire` take the ledger's lock (`<slug>.jsonl.road.lock`, as `leg` and `note` do), a
  plain `free` and `retire` the project's `.claims.lock` (as `claim` does). Each reads the ledger again under the lock.
  Before, two at once could both say done: a stream opened twice, or opened again by a late log. A lock that stays busy
  for 20 s is said: "another command writes in the ledger of <key> now. Try again." The check of a stream runs with no
  lock, as it can take minutes. Cost: about 6 ms a command (one `flock` process; median of 24, rough).
  Claims: `claim` is refused for a mission with no live lead: "<key> has no live lead, so a claim would hold nothing.
  Start it first: mission start <key>". Before, it was taken, held nothing, and held again when that mission started,
  also on a path that another mission had claimed since. A lead on another host counts by its token. When an agent file
  here cannot be read, nobody knows which leads live, so the claim goes on as before. Limit: a lead archived in Paseo
  with no `mission retire` still leaves its claims in the ledger, and they hold again at the next start.
- 2026-12-08 ~07:5x, via create/policy-service: the six parts (State, Transitions, Preconditions, Postconditions,
  Invariants, Liveness) are the questions that shape a road, each asked again at its own moment. Leg six (ask).

## Waiting on the human
- 2026-12-02: the human found the hard gate and the restart after every leg too disruptive ("fast, not bureaucracy")
  and asked Fable for a balance. ask-gate and ask-hook are cut; ask-lite asks for the light plan (Fable's, mine too):
  a hint on done instead of a refusal; the card of the now leg added to the compact hook (lead-ledger.sh already
  prints road, ledger and rules after a compaction); a restart only at a leg boundary above 200k, opt-in; measure
  first (context at each leg done and $ per leg from transcripts; a cold-start test of a done leg's card).
  A yes changes Done when 2, 4 and 5 of the page.
- 2026-12-02, later: the human asked for a custom compaction (instructions) and a tool that analyzes the context.
  Claude Code: PreCompact stdout (exit 0) becomes the instructions of the summary, has no 10k cap, and the hook gets
  transcript_path. ask-lite now asks for that: mission compact (PreCompact, leads only) and mission context (on demand);
  needs one PreCompact entry in ~/.claude/settings.json. Measured on this session (3 compactions): tool inputs (my own
  scripts) about 470k of 890k rough tokens, tool output about 240k, thinking about 100k, text about 60k.
- 2026-12-02, Fable on that: steering keeps more but frees no room; static text is most of the value (plus git status,
  now leg, open streams); "drop what git holds" can drop uncommitted work. Order: measure 3-5 lead sessions, a lead rule
  for small scripts, a static text tried by hand with /compact, then mission compact via PreCompact, mission context last.
- Small, from the cross-review of note (a yes each, low worth): news prints a note as `note null: <text>`, the bash
  CLI the same; pick: print `note <leg>: <first line>`. The board counts a note on an answered ask leg as "The lead
  after it"; pick: keep (a note is the lead acting).

## Traps
- A fork of a session: copy its JSONL in the shell with sessionId replaced (not through REPL file()/write(): those calls
  are saved in the transcript with their contents; the lead's grew from 64 MB to 272 MB), then `paseo import <uuid>
  --provider claude --cwd <repo>`. Send a slash command with `env -u PASEO_AGENT_ID paseo send`: from an agent, Paseo
  puts a sender line first and the command becomes a plain message.
- Hooks call `mission` with a 20 s timeout; keep read commands fast and quiet on stderr.
- Golden cases of the old commands come from the frozen bash; new commands have no bash, so their golden output is
  recorded from the binary and checked by hand.
