# Handoff: bugee

Written 2026-12-14 by paseo-6f70285. Repo: this repo. Mission page: `docs/missions/bugee.md`.
Leads so far: paseo-6f70285 (generation 1), the daemon lead of 12-15 18:22 (generation 2), parked 12-16 ~07:00 for the
move of Mission's home to the home host; generation 3 (12-16 07:03-08:53, on the old host) parked at the human's word (via
migrate-to-smith 08:5x: leads run on the home host). Do not resume any. Generation 4 started on the home host 12-16 09:05.

## Handover to mission/app (12-23)
The human, 12-23 02:5x, in the chat of mission/app: "consolidate plugin-paseo and bugee to be us". This mission ends and
mission/app takes the open legs below. The rest of this file is history and how-to.

### Shipped last by bugee
- b-answered: fae688d9 and 897aa5b5 are live; 8fdfb5b7 (menu row, folded group count, the brief's Blockers) is on main and
  goes in the next release. Not proven: no real ask had an answer on the live app yet, only tests and their pictures.
  Small rest: `stateOf` in app/src/board/answered.ts repeats the rule of `shown` (tinker/plain refuses a shared helper).
- b-model-touch: 9b0bf821, live in build 2026.12.23-0505. Not proven on a real phone: ask the human. Small rests: a taken
  pick is shown 1.5 s more, a fixed time; a tap outside while the model picker fades out goes to the picker; a send right
  after a pick waits for it, at most the Paseo client's own 60 s per call.
- The last sweep, 12-23 05:15, build 2026.12.23-0505: 29 of 30 steps on phone and on desktop; cold-links is red (leg 1).

### Open legs, the ones that matter, in this order
1. **b-chats-cold** (P2). Cold /chats and /chats/{agent} draw the rail after the socket's first data. Likely cause, not
   proven: the chats and chatsChat loaders both return `ChatsScreen.preload?.()` (app/src/routes.tsx, about lines 370 to
   388), so the rail waits for the chunk. Next: prove it, then draw the frame first. The sweep step cold-links is red on
   these two until then; the other five links pass. One rough run on the busy box, 12-23 05:15: the first page of /chats
   came after 0.8 s on phone and 7.2 s on desktop.
2. **b-permit-red**. A mission whose lead or doer has a pending permit shows red in the menu. Today only an open ask or a
   lead waiting in a terminal does. Files: app/src/board/answered.ts (`stateOf`), mission-row.tsx, order.ts.
3. **b-place-live**. f-place (fed0da8b, 84267fd9; the human's yes is under "Waiting on the human") goes live with
   mission/mediator-2's live-8, which asks the human. Next: check that a new lead lands on the picked host. The ledger's last
   "host: " step line says where it went; the "host: picked" line on stderr comes before the start and can be wrong.
4. **f-offload**. The human, 12-22 06:4x: use the fleet, "agreed" to place agents by load, then spread offload. This is
   also the yes to change the live offload tool. Not started. Next: pick the check host by load as src/mission/place.ts
   does; the code goes there and the results come back.
5. **b-codex-switch**. The Codex usage watch runs in lead-mcp (ec143124, 9fb027ca) and is in the live bin since 12-23
   02:49, off. Next: config `codexWatch` with `dry: true`, compare its lines with the old timer mission-codex-watch, stop
   the timer, set dry false, delete the old script. Never run both without dry: they would move a lead twice.
6. **b-idle-compact-tk**. The human, 12-21: move the box's five Paseo jobs into the mission daemon one by one and delete
   the dead scripts. Done: idle compaction. Built: the Codex watch (above). Left: paseo-clean, paseo-garden,
   agent-cli-update.
7. **x-w1, x-w2, x-w3, x-integrity, x-r3** (one lead per mission, no matter what; the human, 12-17). Seven commits never
   reached main: ref keep/bugee/x-w1-safety (be6ba4a0): doctor and retire never touch a workspace on a host, retire parks a
   far lead until proof, who reads both names. xr-s4, xr-s5 and lead-dup did much of this later in the app. Next: compare
   these seven with main and take only what is missing in src/mission. Known gap: a host that never comes back blocks its
   mission; it needs a release step that the human approves.
8. **b-newest-flake**. app/tests/browser/newest.test.tsx, "scrolled up a screen, a button goes down to the newest", fails
   under load, also after 7e2838d0, and passes alone. Next: is it the test's wait, or a real late scroll? chat-screen.tsx.
   Each of these failed once under a full check on 12-23 and passed alone: chat-scroll-shift, doer-switch, file-panel.
9. **b-asks-step**. A sweep step that opens /asks and compares the asks and the Answered marks with the ledgers. Read only.
10. **b-<host>-read** (the leg names the linked host). mission status and send sometimes print that a host does not answer, while the link is up and sends
    arrive. Next: find which read times out.
11. **b-reconnect**. The Reconnecting banner. Shipped 0e2866e..5348861. Next: read mission.linkLog in the human's tab.
    Known low: one key per origin, so tabs mix rows.
12. **b-far-chat-slow** (the human, 12-17). A linked server's chat came late: the timeline read starts after the pane mounts.
    b-first-rest (a8fe12f8) gave /chats/{agent} its first data. Next: measure again before any change.

Small, take them when you are near: b-feed-slow (feed.replace: one setMany, once @tinkered/core has it),
b-observer-microtask (app/tinker/components/telemetry/queue.ts:137), b-mobile-chat-shift (a phone mission switch can move the
next chat row; intermittent), b-main-style (about 88 files unformatted), h-journal-time (scripts/health.ts can time out),
b-who-host (mission who with no argument in a host's worktree; not checked since 12-16), b-new-flow (the lead rules do not say
how to start another mission: mission new, then mission send), b-file-names (images sent inline lose their name),
h-paseo-db (Paseo keeps every timeline row; 1.5 GB on the old host; never read it whole there), h-worktrees (about 35
.claude/worktrees/agent-* in the shared checkout; some have commits that are not on main).

### What runs because of bugee
- Stopped at the handover: the doer and the heartbeat bugee-hunt. The lead stops when the human retires the mission.
- Keep: nothing of ours runs as a service or a terminal. mission-codex-watch.timer is the old job of leg 5.
- The live sweep after each release, from a clean checkout of main:
  `cd app && bun install --frozen-lockfile`, then
  `SWEEP_URL=http://<HOST>:<PORT> SWEEP_ORIGIN=<PUBLIC_ORIGIN> offload -- bun scripts/sweep.ts`.
  HOST, PORT and PUBLIC_ORIGIN are in the environment of the mission-app service's main process. It takes about 7 minutes.
  `--steps a,b` runs single steps. The report is report.json in the newest mission-sweep-* folder of the temp folder:
  build, failed, dropped, and each step per view. It keeps the last five folders. Exit 1 = a failed step or a drop.
- A drop means that the app makes a call the sweep does not know. Read the call's server code. If it only reads, add it to
  `reads`, `daemonReads` or the watched set in app/scripts/sweep.ts. If it writes, hold it, as doer.run is held.
- A browser on the service's own address shows only an error, and the public address wants a sign-in: look through the sweep.

### Kept work
46 old bugee worktrees were removed on 12-23. What was not on main is under refs/keep/bugee/ in the home repo (33 refs; not
pushed). The commit "keep: uncommitted work of ..." holds files that were never committed. Look with
`git for-each-ref refs/keep/bugee`. Delete a ref when you know that its work is not needed.

## Goal
Use orchestration mode for this long run. The lead stays available to the human, assigns bounded fixes and
reviews the results. Give each worker a separate scope and check. Log the owner, worktree, evidence, blockers
and next step on each stream as they change. After a restart, check the ledger and active workers before resuming.

The owner confirmed on 2026-12-19 that Create is in an internal trial. During this trial, production video
samples may be used to verify the work and learn from usage to improve the service. See the decision on
`ask-hub-reader`. Tool Max coordinates access for this check. Use the minimum sample with existing scoped
access. Preserve the no-repeat instruction and verify prior use first. Keep raw data out of the ledger.
External model transfers and spend require separate authorization. Revisit this scope when the trial ends.

The human clarified the 12-17 report on `ask-restarts` as the Reconnecting banner during cross-server navigation.
Ordinary switching did not reproduce it. Delayed replies during a browser network change did, including a change
after a ping began. The probe saw no service or page restart. Track socket closes separately from service uptime.

A long run (the human, 12-16: never end; no bugs is not a reason to stop). The ledger says `run: long`; a
heartbeat (Paseo, name bugee-hunt, hourly at :17 UTC, id d589a146 on the old host's daemon) wakes the lead to hunt when nothing
is in flight. It belonged to generation 2: remake it for the new lead (paseo skill, create_heartbeat) and delete the old one
if it still fires. Its prompt: "bugee heartbeat (long run). If work is in flight (a fix agent, a job, a ship), check on it
and end. If nothing is in flight: start the next hunt from docs/missions/bugee.md "Each round" (health run, then a soak or
the checks on main, or the live sweep if mission/app shipped since the last one), put what it finds on the road, and
report as the lead rules say."
Kill Mission's bugs round after round: a failing test first, a fix by a subagent in its own worktree, the lead's
check and a cross-review, one commit per bug. The human picks the order and says what is a bug.

## Done
- 2026-12-21: compact keeper in the mission daemon (a42799e..19d1910; leads only; Claude 45-56 min, Codex 26-29 min;
  config word compact). Switch flash: the route waits for the chat's first page and frees it after 5 s (fcc7e05..5441527).
  One icon per place on rail and dock (46c9425). Sent messages show a chip per file (d8fa78c). Mail: send refuses over
  16 KB, the mailbox cuts a note over 4096 code points, an idle lead gets mail 20 s after the last note (4a283f2..fdc5158).
  Live app src-3988fbb (build 1124, rollback src-57bbac2); bin from main fdc5158 (backup mission.bak.pre-fdc51582).
- The app switch script checks that the release link is src-273a0153 (mediator-2 moved it 12-21 10:33).
- Mission page agreed by the human 2026-12-14 ("yes to all asks"), committed c54546b.
- b-worktree: the mission config now lists worktrees.mission (backup .bak-2026-12-14-bugee beside it); live leads move on their next start.
- Baseline 2026-12-14: root bun test 486 pass, root tsc ok.

## In flight
12-20 (round 8), live 69a9722 build 2026.12.20-1031: the app lead's 49f910c + e7eb02d, 3fcf273, 8842e43, 7150540, 0135584, ca3a196, b49921d (a release
worktree on that line; main gets the same commits). Rollback chain: src-99f3aed, src-f5efbaf, src-90ef2d5, src-49f910c, src-27932f1, src-57c7a32, src-1302635, src-5328d53, src-50e88f6, src-1b7151d, src-468cafa, src-8fc3a2e, src-b10bd56, src-5d56868.
- b-bun15: 2329fec, the AOT server is compiled by stable Bun 1.5.0 (human 12-19). mission-ops aot-build.sh (mission/app)
  still fetches the canary.
- b-reconnect: 99ff596 each tab keeps mission.linkLog (last 200 link events) in localStorage; 8bb0462 a hidden page
  shows no Reconnecting; 56a06be + 5801a5c a wake check drops a socket dialed while hidden. Fable cross-review done 22:20; open low: linkLog is one
  key per origin, so tabs mix rows. 427f3c0 adds socket dial/open/close rows (12-20 00:12 a return took 5.1 s; cause
  unknown). 427f3c0 reviewed. 0e2866e..5348861: an open socket gives the link one 4 s grace per outage, only while shown (the
  streams wait out Tinker retry backoff up to 5 s after the socket opens); four Fable review rounds. Open low: a Paseo
  plus link outage can flip paseo -> reconnecting after an open; Retry now waits up to 6 s after an open. Next: read the human's tab record to
  confirm (how: the inspect socket, what "storage", filter mission.linkLog; empty answer = no tab open).
- b-term-keys: bbe9f15 terminal keys as Paseo's terminal routes them (src/paseo/term-keys.ts): Ctrl+V and Ctrl+C copy
  and paste off a Mac, Ctrl+Shift+C copies, Mac Cmd/Option edit keys, macOptionIsMeta. The key bar holds Ctrl/Alt for
  the next key and has Paste (prompt fallback), Home, End, PgUp, PgDn. Fable review done (6 found, all fixed). Next:
  the human's phone check.
- b-attach-send / b-sent-card / b-term-enter (human 12-20 08:00): 3fcf273 photos drawn at most 2000 px in the browser,
  0135584 app socket maxPayload 100 MiB (Tinker default 1 MiB closed a photo send with 1009), 8842e43 failed-send card
  spaced and says why, 7150540 Enter on the terminal key bar. Live f5efbaf. Open: the Cloudflare hop with a big
  frame is untested (login 302); HEIC on desktop Chrome goes unresized.
- Release: stage a worktree src-<sha> from the mission checkout, run the package script there, then switch with the
  stamp-checking switch script (it rolls back by itself). Run nothing else in the release folder after the package
  step: check:plain there rewrote dist/client/index.html and the switch's stamp check failed (12-19 15:35). The app
  lead's 57c7a32 had no app/mission-cli.env and its inspect socket was gone: the switch checks the old release loosely.
In the ledger: `mission ledger mission/bugee --verify`. Round 1 (leg r1). Shipped and live:
- c935950 b-create (dialog shuts and opens the mission), build 2026.12.14-0812.
- 558f4a2 b-recents, b-switch-anim, build 2026.12.14-0856.
- 0b427c2 b-detail, b-ask-chat, b-long-entry, b-row-admin, build 2026.12.14-0905.
- 6ed5551 b-subagents (data, card under the Agent call, count), build 2026.12.14-0911.
- 807de2e b-create-menu (the dialog shows each real step, opens the mission when ready), build 2026.12.14-0955.
- efcd2af b-detail-follow, build 2026.12.14-1000.
- cb61d41 b-subagents-ui (one-line card and composer list, side panel with the live timeline), build 2026.12.14-1241.
- 7273a63 b-offline (offline page from the service worker, 502-504 too; reconnect bar, Retry now; a server check every
  30 s), build 2026.12.14-1316.
- 91fbd97 b-polish (a throw after ready kept; stop message; The brief by route match), build 2026.12.14-1358.
- c011c69 b-tool-shift (CLS 0.369 to 0; render per chunk about 28.6 to 4.1 ms; runs of steps never remount; markdown
  by blocks; scroll hold for Safari; gfm deps declared; row-menu admin test 45 s), build 2026.12.14-1448.
- e93591a b-polish2 (own words when a ready mission cannot open; check-sw 404 step), build 2026.12.14-1507.
- 46dc657 b-md-split, b-polish3 (the streamed split matches a whole parse; failWords tested), build 2026.12.14-1525.
Held: the CLI first-line commit 7d1da98 on branch worktree-agent-a0fe6acc980d04cf8 (the human chose app-only).
Worktree subagents running (each returns branch commits, unpushed):
Round 1 is done (leg r1). Round 2 (leg r2): green baseline at 15:29, then the human asked for a sweep (16:43).
app/scripts/sweep.ts is a read-only Playwright pass over the live app (offload --host <old host>, the only host that
reaches it; a localhost relay with a per-run key, an allowlist of read calls, 405 for writes). It found, all now live:
- d9fa2b5 b-offline-start, b-bar-shift (brief reads in place and reread on link return; the bar is a one-line pill), 1819.
- 0e53ce5 b-older-shift (the chat hold is the only scroll anchor; Chrome's own anchoring doubled the correction), 1753.
- bddccab b-telemetry (tab telemetry every 5 s in batches; filed upstream as lagz0ne/tinkered#136), 1758.
- 93895a9 b-stale-chunk (a tab open across a deploy reloads once on vite:preloadError, after the worker keeps the
  new shell), 1903.
- 637e024 b-stale-lows (a refused store write ends the reload wait; warm-up imports caught), 1921.
- af51cfd b-span-flood, e30e8bc b-flood-lows (a loaded older page writes its lines in one go through a tick watcher,
  since Core tells readers of writes made inside a watcher once; asked upstream for a real batch as
  lagz0ne/tinkered#137; Steps rows read only their own lines; telemetry about 400 to 205 records a second), 1953.
- 3170e5c b-recover-shift (the agents cell copies the live list first, then follows it: offline and cold start keep
  the lead layout; recover CLS 0.44 to 0.016), 2004.
- dfa5500 b-subagent-of (a call's card reads only its own sub-agent), 2019.
- 7a423b6 b-card-shift (a fold tapped while scrolled up is the held line and opens in place; at the newest line it
  still grows upward, on purpose), 2030. Run 10: phone card CLS 0.127 to 0.052, 162 records a second, no failures.
Round 2 closed 20:34. Sweep fixes 370f0c4, 4211469 (pin the card that has Open; the report records the live build).
Round 3 (leg r3, the human picked A at 21:25: sweep what mission/app shipped today):
- b7033e2, 49bf62d (live 0019, 0054): the sweep visits the brief's Commits, local and host files, a host page and a
  host agent's chat; it never opens a dotfile; a slow read fails instead of passing; a host counts as read when its
  heads hold steady. Run 11 found no errors there.
- b-host-lows: the host page and folder shifts and empty states went to mission/app, shipped there as 9c98567;
  an offline host has no link by design.
- 88b311a b-jump-shift (the hold re-takes its places after a jump, so Find and a sub-agent tap land at the middle and
  stay; the tap jumps, no glide), live 2026.12.15-0150.
- f00928c (live 0204): the sweep counts an empty folder's text as read. Run 12 on live 0150: phone card CLS 0.625
  (run 11) to 0.065, host page and host files 0, 130 records a second, no failures. Main 6a5ff15 green: 555 pass, tsc ok.
Round 3 closed 02:04. Round 4 (leg r4, the human picked A): after each mission/app ship (it sends the live sha), a
  sweep run on live (b-watch), then a leg per bug. Last swept: live 0150 (run 12); nothing new shipped since a292a55.
Round 4 shipped 08aa471..c0da92f (live 2026.12.15-1040), all with a test red before the fix:
- b-rail-faded 6fd208a..5f6e4b8 (folded Rail project part at opacity 0.75; contrast read in the test).
- b-keys-typing 2ff385c..f38a17d (Ctrl/Cmd keys while typing, own mod only, Cmd on a Mac; Cmd+K in Keys) and
  c2a764b (routes.tsx: a route hook on a closed scope is no unhandled Disposed).
- b-foot-menu ca31f5e..ce7fe7a (one Actions menu in the brief foot, Stop asks first).
- b-menu-stays d02433b..7ccac8b (a menu opened by hand stays open; overlay only below lg).
- b-new-timeout 57a28dd..32ef693 (mission new: 120 s with no new line stops it, cap 900 s, kill after a grace).
- b-tinker-048 6f3581d, 60ae34a (Tinker 0.48, feed writes in batch()); b-mem-leak 855528b, a44e1d6 (a chat no view
  reads is forgotten after 5 min; still to measure on the human's tab with the inspect memory ask).
- b-flaky-create 8307c41, bebc051, 410fcfe, 8a4ac73 (explicit timeouts; browser testTimeout 45 s; maxWorkers from
  OFFLOAD_CPUS). b-term-oom: not the terminal test; the full check peaks 4.9 GB on the old check host with sized workers.
- Sweep: soak mode, Profiles/Chats steps, write guards for profiles.add/signin, updateAgent, createAgent; inspect memory ask.
Then, each with a test red before the fix:
- b-chat-cls f4e6063..c011811 (live 1109): a chat picture's box takes its natural size from a probe on mount; phone
  shift 0.445 to 0.0001.
- b-card-cls: no bug; the 0.5 was the sweep's own scroll-up, and Chrome misreports layout shift in a column-reverse
  scroller when rows above the view shrink (rows move 0 px). Repro kept outside the repo.
- b-bar-overlap 6f457fb..fe4ba0d (live 1145, then 1148): the ask bar keeps pb-6 for the working line.
- b-swipe-stuck and b-foot-backing, b89afa2..bd36031 (live 2026.12.15-1227, 207bcbe): the phone menu opened over
  the brief no longer has the chat aside on top (an old bug the new mission create/dub-flow exposed in the sweep);
  the working line is a solid full-width band, chat foot pb-6, newest button bottom-8.
- b-ws-shift and b-row-guess c70e5ce..23f3d5a (live 1353): workspace rows 56 px and mission rows 64 px both before and
  after they draw (contain-intrinsic-size equal to the drawn content box), no "No workspaces yet." flash, a fault keeps rows.
- b-first-dollar ac20764..2cb0e2c (live 1413): an outage. first.server.ts put the first data in with String.replace and a
  string, so a chat line ending in $' pasted the page's tail into the JSON; every screen with first data hung on the
  splash. Now a replacer function. b-hint-dollar dfe4513..cd71d0a (live 1456): the same bug in the worktree hint.
- b-brief-shift (live 1548, b673636): the first page carries the workspaces (left out while Paseo is out of reach), the
  part is held for the tab's life, Where it works is keyed per mission; phone brief 0.084 to 0.
- e77309a (live 1710): b-recover-shift (the first page carries the menu's kept order, so an offline reload draws rows in
  place), b-tele-refused (telemetry status write in a caught microtask; inspect book made at start), b-feed-slow ours
  (feed.replace finds twins through an index: 521 to ~100 ms at 2000 rows).
- ask-ws-order: the human said Ok to A (16:30): the workspaces screen sorts once per visit and holds the order.
  b-ws-freeze shipped 96a6a89 (live 1812): sort once per visit, hold project and row order, a fault or empty answer keeps it.
- Sweep 2b36138 + 1988483 (in 71700b3, live 1819): link.ping on the relay's read list; long tasks with their frames'
  scripts, box load per step, --steps, --scroll-chat, --profile (CPU profile of a step).
- Flaky under full-check load, each passed 3 of 3 alone: mission-row-shift desktop (held -1: no row found yet; poll for
  the rows before measuring), menu-back (orders 2; see b-row-remount), chat-scroll-shift desktop (once).
Generation 2 (12-15 evening, in its own worktree on the daemon):
- Run 30 on live 1821 (mission/app 066da33, /agents order): all pass, /agents 0, no long task over 400 ms (run 29: 2 s).
- b-mem-leak done: tour soak on live 1821, retained heap after gc 30.2, 28.5, 28.6 MB (pre-fix 45.4 to 47.1 growing).
- b-scroll-row: phone chat-scroll 0.23 was Chrome's column-reverse misreport (a probe of row rects per frame: no read
  row moves), but three stand-ins were wrong: step lines and a closed Steps run held at 20 px draw 16; a call with a
  sub-agent card draws 56. Shipped 2d8c5fa..388b2da (live 2026.12.15-1943), test red first, two Fable reviews.
- Run 32 on live 1943: all pass; Chrome CLS phone chat-scroll 0.14 (another chat, a row shrinking above the view) and
  phone subagent-find 0.14: judged with b-sweep-visible, no line a reader sees moves (run 34).
- b-sweep-visible 6d14418..40688ac: the sweep's visibleMove per step (scrolledUpPx, pinnedPx, quiet frames),
  measured after paint. Read it, not Chrome's CLS, for a chat step. Limits on leg b-sweep-visible-2.
Open: b-sweep-visible (the sweep counts on-screen row moves, not only Chrome's CLS). b-feed-slow (Tinker keyed put is O(n^2); Duke picked a bulk setMany, ADR 0211, Core card core/set-many: on that
  release replace the loop of lines.set in feed.replace with one setMany(rows) and add a timing guard), b-feed-same
  (skip unchanged lines on a re-read: 21.5 to 0.7 ms; changes one test's meaning, needs a yes), b-row-remount (menu rows
  remount in place on reconnect, no shift), b-switch-shift (desktop 0.22, not seen since run 24), b-watch (sweep after each ship).
Upstream (tinkered/issues-zero): the export-in-read Core fix (reset the reading marker before the build span closes) is
  in a patch release to come: then drop the microtask in telemetry/queue.ts and keep tests/telemetry-read.test.ts.
Sweep runs 5 to 9 are in the sweep folder; run 8 is the last full one. Left from run 8: paseo.chat.shown about 77
records a second (writes to single lines, nothing cheap to narrow); long tasks up to about 400 ms in the sub-agent step.

## Next steps
0. Round 6 (r6, the human's UX list 12-16 04:27 + 04:28 switch flash) is LIVE: generation 3 (12-16 07:03, on the old host)
   ran full check 5 (OK), rebased onto 3b07f8d, full check 6 (OK), pushed 3b07f8d..9772cf9, deploy.sh bugee-r6:
   live 9772cf9 build 2026.12.16-0732, "signal-text" in the live binary. Sweep run-r6b on 0732: all steps pass, 0 dropped
   (after 9ef9172: the sweep reads a lead as [data-lead], the dot is gone). Small picks reported to the human (they may
   overrule): orbit icon, 12rem fold box, toast over the chat's first line, running vs idle by weight only, "Where" only
   for the main checkout. Before/after shots: the agent worktrees' app/.shots/ux-* are older than the last commits;
   show the sweep's own shots of the live build instead.
   u-review (now): a Fable cross-review of the batch (6 findings, note on the leg); a fix agent in its own worktree
   takes 1 (answer keyed by leg only), 2, 3 (menu move past folded rows), 4 (pick: in words), 5 (copy fallback);
   held page reads refetching per recent mission waits a measure. Heartbeat bugee-hunt 1f90e751 was deleted at park; generation 4 made fee78cea on the home host (same prompt, 17 * * * * UTC).
   Also: b-observer-microtask (tinkered 0.48.2: drop the microtask in telemetry/queue.ts except a span ending inside
   another reader's build), b-new-flow (lead rules: start another mission with mission new, then mission send).
   08:44 (gen 3): u-review shipped 2b31b5b..eb6f542, live build 2026.12.16-0843 (two Fable reviews; the per-Answer
   session for the kept answer was reverted: it hid "answered" from the ask bar and threw Disposed on a late answer;
   the edge is leg b-answer-kept). Sweep fixes 9ef9172 ([data-lead]) and 2c7fc4f (termOwners cell). Sweep on 0843:
   5 failures from the move to the home host (the old host's app lists only work/*), not the build. Asked mission/migrate-to-smith
   08:48 which app is live now and how to deploy and sweep it; until it answers, deploy and sweep the old host's app.
1. When a subagent returns: rebase onto origin/main (graph conflicts: take main's, then regenerate), one offload run
   of `tinker check --write` plus the build (pull graph, effects and app/dist-new; always --host <old check host>: work/perf
   12-15, a full check on the old host loads its disks past the limit; plain test runs stay unpinned), a fresh Fable cross-review, commit the graph, push, move app/dist to the old-dists folder,
   rename dist-new to dist, restart, read the build stamp.
2. Next round: run the baseline again and read the hosted app's log.
3. Round 5 (r5, the human 12-16 02:15): Paseo and Mission health: memory, leaks, disk. See its legs and notes.
   Split with mission/no-more-bugs (12-16): they take speed budgets, the unexpected, UX by real tasks.
4. Each hunt per the page's "Each round": `bun scripts/health.ts` (exit 1 = a trip), the live sweep after an app
   ship, a soak, the checks on main.

## Waiting on the human
- 2026-12-23 00:0x UTC. The human said "Yes" (in the app, on ask-place-lines) to all 5 lines of f-place. This is the
  yes for that output change: `mission start` and `mission new` print "host: picked <name> (load <x> a CPU; home
  <y>)", "host: home (the least loaded)" or "host: <name> (pinned)"; the new error "no host has a clone of <project>,
  home neither: clone it once"; and a `mission doctor` row "host <name> load <x> a CPU, <n> agents" for each
  host that answers. The config's "place": "home" turns the pick off.
- 2026-12-22 06:1x UTC. The human said "mailbox content should also be formatted (and encouraging to send using
  formatted text, at least md)" on b-mail-not-you. This is the yes for two new output lines: "Text is shown as
  markdown." under a Mailbox block's head, and "Text is shown as markdown in the app. Use lists and code blocks." in a
  lead's mail rules (mediator on). The send usage and its errors stay the same: the bash golden tests pin them.
- 2026-12-21 08:2x UTC. Duke said "b-mail-size: A": `mission send` refuses text over 16 KB with a new error line
  (use a commit or a file), and the mailbox shows a note over 4096 characters as its head plus a [cut: ...] line.
  This is the yes for that output change (06c3b01).
- 2026-12-17 07:58 UTC. Duke said “Yes, and fix attachment as well” to the recommended A and yes.
  Block start/new/adopt only for missions tied to an unreachable machine. Duke approved the needed output changes
  for doctor, retire, send errors and who @id. The app team will deploy the attachment fix after both sets of checks.
- Nothing. ask-ssr-clean was answered "Yes" at 12-17 00:01 and is done.
- Trap (b-term-gone-3): the Paseo client throws DaemonRpcError for an error answer. Its message is
  "<words> requestType=<type>". Read the daemon's plain words from its userMessage, and fake that shape in tests.
- Open with mission/app: b-far-chat-shift (a far lead's page shifts, cls 0.31 desktop, 0.13 phone).
- none (ask-r4 answered: A). Small pick, the human may overrule: the sub-agent tap jumps, no glide.
- none (09:15). ask-create-line answered: wait until the mission is ready, show the steps (b-create-menu).
- Small picks taken, the human may overrule: recents only while the menu is folded; the foot says works, waits,
  starts or has an error; a failed menu command shows a line at the menu's foot, not a toast.

## Traps
- codex has no login here: cross-review with a fresh Fable agent.
- A leftover app/dist-new (a folder: test -d, not index.html) is copied by offload and fails tinker check with about
  6500 blank-lines findings: move it out before every full check.
- mission/app's lead is live and claims most of `app/src` and `app/package.json`; the shared checkout holds its
  uncommitted lines. Never `git add -A`; commit only bugee's own paths.
- Full checks (root tests, tsc, tinker check, browser tests) go through offload, never straight on the box.
- offload installs only the root bun.lock: app commands need `cd app && bun install --frozen-lockfile && ...`.
- work/perf (12-14): subagents run only single test files through offload; the lead runs the full check once per
  change. Building from the shared checkout would ship other leads' uncommitted lines: build in a clean worktree.
- The shared checkout's main may not fast-forward when another lead has uncommitted lines in a file you change:
  push from the worktree (`git push origin <sha>:main`) and tell that lead.
- A stream's check is set at open; `mission log --check` refused a check that passes now. Write checks that run fast at
  close (offload browser checks time out in its line).
- A dist built before another lead's push rolls back their change: rebuild after every rebase before you deploy.
- offload has 1 slot on each host; four runs at once wait in line. work/perf (12-14 13:13): pin --host <old check host> only
  for browser test files and the full check; plain tests, typecheck, lint and check-sw go unpinned. Tell subagents.
- A test that races a timer (setTimeout 400 ms vs the next key) can miss an exit under offload load and fail the
  exits stage: answer on a gate the test opens instead (slash.test.tsx, cb61d41).
- Another lead's dist can be built before your push and roll it back (1540 lost b94fd74): after any deploy, grep the
  live dist for a string your change added, and rebuild from main if it is missing.
- tinker/plain covers every named function in src/, cmds/ and tinker/; a const arrow passed by reference does not pass.
- offload copies untracked files: an old app/dist-new left in a worktree makes the next tinker check fail on thousands
  of blank-lines findings in dist-new. Move it out of the worktree before a second full check.
- Core's watch fires on change only, never with the current value: copy the value once, then watch.
- A full check run while a subagent still edits the worktree checks a mix: run it again once the subagent has committed.
- The hosted app's log had one `core.span` line per span until 8ae512c (live 12-16 0326); logs from before that
  need them filtered out. Spans still go to the trace store.
- Offload: one run per round of checks (chain them in one bash -c), at most 2 runs at once across the lead and its
  subagents (work/perf 12-16). No full reads of big files on the old host (a dbstat read tripped its IO guard).
- In this worktree: claim and go on, no message to other missions first; settle clashes at rebase (the human,
  12-16 03:07).
- deploy.sh (mission/app's, 12-16) refuses only when a commit the build lacks touches app/, a root input in the
  build's metafiles or root package.json/bun.lock; other commits landing during a build no longer void it.
- A chained `cd && git rebase ... | tail && git push` hides a failed rebase (tail exits 0): check the status before a push or a deploy.
- The old check host runs at load ~33 on 8 cores; a full check gets ~2 CPUs (OFFLOAD_CPUS). With Vitest's default workers each
  full check failed on a different starved test (6 of 7, 12-15); vite.config.ts now sizes maxWorkers to OFFLOAD_CPUS.
  A test that fails only in the full check: time it alone on main and on the branch (3 runs) before you call it a bug.
- Never scan the home folder or Paseo's worktrees folder with find (it stalled the live apps, 12-15); use known paths.
- Awaiting a promise made by an earlier REPL script counts as script time; await the offload call in the same script.
- After a rebase onto another lead's app ship, re-run the full check and rebuild: a dist built before it removes their feature.
- String.replace with a string replacement expands $' $` $& $$: pass a function whenever the replacement holds data.
- tinker/plain refuses an exported plain helper (worktreeHint): test through a component or an operation instead.
- A cherry-pick of a commit that only changes tinker.graph can go empty after the graph conflict is resolved; the pick
  helper's --continue then leaves the pick open. Drop graph-only commits from a bundle; the full check regenerates it.
- The sweep relays only the calls it knows: a new read (mission/app's link.ping) is dropped and the app resets its socket
  in a loop. Add each new read to the sweep's read list before you trust a run.
- A sweep failure is not always the build's: live data changes (a new mission without a workspace, a chat line with $').
- mission/app's 1146 deploy dropped bugee's fe4ba0d (built before it); their ship.sh and deploy.sh now refuse a build
  without all of origin/main. Still check the live dist for a string your change added after every deploy.
- A sweep failure that starts on a build is not always that build's: live data changes too (a new mission without a
  workspace sent the sweep down an old broken path). Bisect with a test before you blame a lead's commits.
- Count hosts in the sweep by Settings' [data-host] rows, not Open links.
- The bench config's "mission" target is stale (refuses): export SWEEP_URL=<the live app's own address, from the
  mission-app unit> before bun scripts/sweep.ts, or every step fails on the relay's ECONNREFUSED.
- A soak waits on a URL: run it as a plain background job from the worktree's app (bun install there once), never in
  an offload slot (work/perf 12-15 19:12). Sweeps and test files stay in offload.
- Chrome's CLS in the chat (column-reverse) is not proof of a move: a row growing above the view reads as 0.2-0.4.
  Check row rects per frame before calling a chat shift a bug.
- Since 12-16 08:50 the human's app is served from the home host. Since 11:11 mission/app owns deploys (migrate-to-smith is
  done); bugee may run them too: docs/handoff/migrate-to-smith.md "How: deploy a sha" (a src-<sha> worktree, build,
  move the current link, restart; the old src-<sha> is the way back). After bun run build (from app/): bash
  scripts/build-aot.sh (about 4 min on the home host; builds dist/server.aot, probes it on a spare port, swaps it in and keeps
  dist/server.bundle; non-zero exit: ship the bundle and tell mission/app). Without it the server is the bundle
  launcher (~261 MB vs ~155 MB). Tell mission/app each sha you deploy. The old deploy.sh is retired: never run it.
- The sweep runs on the home host against the home host's own app (since 12-16 09:07): SWEEP_URL = the mission-app unit's HOST:PORT,
  SWEEP_ORIGIN = its PUBLIC_ORIGIN (the public-origin config file on the home host still names the old origin). The live build
  is the src-<sha> folder that the mission-app folder's current link points into (its place is in the machine config).
- offload on the home host (no --host) runs IN the worktree, not a copy: never change files inside an offload command, and a
  full check started before an edit checks a mix. Run root `bun install --frozen-lockfile` before the app full check in
  the same offload command (binary.test.ts needs the root packages). One graph conflict per rebase: take main's
  app/tinker.graph, then `cd app && bunx tinker graph --write`.
- `mission who` with no argument fails in a worktree on the home host (leg b-who-host); give the full path of the project checkout instead.
- Ship from the worktree: git push origin HEAD:main, deploy the sha as above, then grep the home host's live dist
  (current/dist/host.js in the mission-app folder, for server code) for a string the change added.
- Run `cd app && bunx tinker check --no-tests --json` locally (about 15 s) before any full check: the r6 branch agents
  ran none and the batch then hit 12 type errors and 19 rules findings over three full checks. Tell every app subagent
  to run it before it reports.
- useData(query, selector) does not type (the selector form is for cells); read the rows, then compute.
- A component that reads board.live.missions.where({}) draws again on every mission change; inside the menu's groups
  that remounted rows (menu-back test). Carry what a group needs in Group (order.ts) instead.
- A toast or menu that swaps one component for another under focus loses the focus (Alt+Shift+arrow keys then go nowhere).
- Rebase, then check its exit code before you push. Never pipe a rebase into tail: tail's exit 0 hid a graph conflict once,
  and main ran 3 minutes without its graph.
- The full check log keeps only its tail. Under load (about 20) it shows "Failed to import test file" or "iframe did not
  become ready" for random browser files. Rerun those files alone (OFFLOAD_CPUS=2, bun --bun vp test run <files>). To list
  every file's result, add --reporter=json --outputFile=<file>.
- /tmp on the home host is a tmpfs with a fixed inode count. A worktree with node_modules under /tmp filled it on 12-16
  (0 free, then a failed install and test imports). Keep worktrees out of /tmp; check with df -i /tmp.
- A sweep finding can follow which agent is first in /agents, not the build. Pin the agent with --agent <id> before you
  blame a ship (b-agents-move: the busy agent, not b-feed-same).
- A stream check that greps vitest output: put NO_COLOR=1 before vp test. The mission tool runs checks with no TTY env,
  and the colour codes split "Tests  1 passed", so the check failed at close though the test passed (b-answer-kept).
- A test run stopped by a signal used to leave Vitest's /tmp/<21 chars>/ssr (4 MB). App runs remove it now (a303a5a);
  Tinker repos' runs still leave them (about 99% of the 7036 on 12-16).

## How
- Check Queue updates with `offload -- bun test test/term-watch.test.ts` from the root and
  `offload -- node node_modules/.bin/vp test run --project browser tests/browser/queue-live.test.tsx tests/browser/chats-screen.test.tsx`
  from app. A visible Queue shows Live once the shared Hub watch is ready. A manual retry refreshes
  the row version before it reads the description. Keep the live sweep read-only.
- From app, run `offload -- bun scripts/sweep.ts --queue-bench` with the usual sweep environment
  and a nonempty Queue. The read-only relay times three visits from Chats in fresh tabs after 8.5 seconds.
  Compare the median of `queue[].ms` in report.json on the two builds. Shared runner timings are approximate.
  Queue IDs open at `/queue?request=hq-…`. Show older reveals rows inactive for three days without changing Hub.
  Also check `/queue?id=hq-…` and `/queue#hq-…` on cold entry. On a blocked row, compare the Unblock position
  before and after its description loads. Keep the read-only relay active, open the confirmation and cancel.
  Exercise writes only on disposable requests. A changed version must dismiss the confirmation without sending.
- From app, run `offload -- node node_modules/.bin/vp test run --project browser tests/browser/{links,queue-links,chats-screen,theme-parity}.test.tsx`.
  Keep the full router fixture separate from the chat fixture. In Settings, toggle twice with the system
  preference opposite the selected theme. Compare control positions and the computed root color scheme.
- From app, use `offload -- bun --bun vp test run --project server tests/sign-in.test.ts` to exercise an
  expired session across tabs with the production worker and a simulated callback. Confirm only one
  interactive redirect, including during telemetry flush, late asset loads and offline retries.
- From app, use `offload -- bun --bun vp test run --project browser tests/browser/{mobile-back,mobile-dock,chats-screen,chats}.test.tsx`
  for the phone dock, back gestures and direct links. On a phone, check that the composer rests above the
  dock until the keyboard reaches it and follows its edge in both directions.
- For an approved home switch, keep the current compiled binary and config for rollback. Check the original
  Bash backup with `bash -n` and its expected digest. Rehearse `bun scripts/switch.ts to` and
  `bun scripts/switch.ts back` with `MISSION_BIN_DIR` pointing at scratch copies. Compare both restores
  byte for byte. Verify the running controller's executable and linked launcher hashes after the switch.
  Compare the default and `--all` ledger listings on both ends from the authorized installer. A lead's
  automated check can verify the saved digests but can only request its own ledger.
- For missing leads in `mission list`, run `offload -- bun test test/tinker/list-leads.test.ts` from the root.
  Compare both commands against all reachable unarchived agents labeled as leads, including background agents.
  A local clone may have no handoffs. Keep handoffs without a lead and group full IDs before shortening them.
  On 2026-12-18 the human answered yes on `ask-list-leads` to adding these rows to the Bash CLI output.
  Preserve the original Bash recordings and check the CLI, plugin, socket and tool expectations together.
  This approval covers the source change on main. Installing the CLI requires separate rollout approval.
- For a missing Working line or unclear sub-agent controls, run from `app`
  `offload -- bun --bun vp test run --project browser tests/browser/{working,host-chat,foot-line,work-hover,subagents}.test.tsx`.
  Check both a linked mission and a host chat whose agent is absent from the local list. The status, timer,
  Stop and queue controls should follow the current host and clear when its snapshot goes stale. The context
  ring can keep the last usage. Check hover and keyboard focus on the row itself and compare its bounds.
- From `app`, run `offload -- bun --bun vp test run --project browser tests/browser/{chat-fit,chat-image,far-attachment,genui,phone}.test.tsx`.
  Check a previous Markdown screenshot in the chat, then open it and use Full size. The screenshot renderer
  uses the agent's approved GenUI image reader. Hashed attachments keep their separate route. For a long
  label in a table, check the installed GenUI bundle too. Some versions scroll wide tables horizontally
  and others stack the cells. Only the table should scroll sideways.
- Mobile Settings checks run from `app` with
  `offload -- bun --bun vp test run --project browser tests/browser/settings-mobile.test.tsx tests/browser/hosts.test.tsx tests/browser/profiles.test.tsx tests/browser/working.test.tsx tests/browser/back-swipe.test.tsx`.
  At 320 and 390 px, check long host addresses against the switch and remove button, then use the Accounts
  shortcut and expand the token form without submitting it. Check a linked account and its usage windows.
  A page can have no horizontal scroll and still paint the address under the buttons. Keep custom profiles
  editable when their providers go offline. Only unused, inactive built-ins belong in the folded group.
- For a remote lead reporting missing ledger updates, compare `mission ledger <project>/<slug>` at home
  with the same command on the linked machine. A successful close followed by a failed check still closes
  the stream. A lead on the older HTTP launcher can write and read the road yet get "ledger runs at home
  only". Both the home controller and the shared remote launcher need the read support. Restarting the web
  app does not update either. The lead may list its own streams and add `--all` for closed ones.
  Keep `--verify` at home because it runs commands. Check on a scratch ledger with
  `offload -- bun test test/lead-shim.test.ts test/lead-mcp.test.ts test/lead-mcp-e2e.test.ts test/mcp.test.ts test/plugin-shim.test.ts test/host-sender.test.ts`.
- Install frozen dependencies in both the root and `app` before the root Tinker check. The browser
  operations script imports Playwright from the app.
- The human confirmed on 12-17 that Tinker rules apply strictly. Workers use `bunx tinker skill list` and
  `bunx tinker skill load @tinkered/core#core`, then the CLI skill for the area they touch. For operations or
  test changes, run `offload -- bunx tinker check --write` in each affected package (root and app here).
  Review the graph and effects diffs and commit deliberate changes. Only a full `tinker check: OK` counts.
  The precheck with `--no-tests` skips tests, effects and later stages.
- For terminal creation and End, run the browser project on `terms.test.tsx`, `terminal.test.tsx` and
  `far-terms.test.tsx` through offload. On disposable daemons, try New terminal → Scratch in an empty
  project list, at home and on a linked server. Verify the shell on the selected server only, then End
  from the pane and from the list. The other server must stay unchanged. Use a fresh test home for each
  daemon and keep the live sweep read-only.
- For slow first paint, include `tests/browser/offline-socket.test.tsx`. With menu order and agents
  supplied in the page, hold the socket handshake until the frame draws. Release it and verify the live
  build and chat arrive. Time the first frame separately from the first live message.
- For reconnect reports, run `cd app && node node_modules/.bin/vp test run --project browser tests/browser/wake.test.tsx tests/browser/connection.test.tsx`
  through offload. Check a quiet link, a network change during a ping, incoming frames, a replaced socket,
  hidden tabs and an outage. The board test in `tests/board.test.ts` also covers unchanged refreshes and account resets.
- For slow recovery, take a visible chat offline for 14 and 23 seconds. Measure from network return to the
  first pong, renewed follow and timeline, cleared chat error and cleared banner separately. A cached message
  can stay visible while updates have stopped. Run the server project in `tests/chat.test.ts` through offload
  to check simultaneous read and follow failures, recovery during backoff and a quiet successful read.
- Generative UI defaults on for a new browser. An existing approval list stays authoritative, including an empty
  list. The live sweep holds automatic data and diff requests from widgets and counts them separately. A clean
  sweep does not verify their contents. Run `cd app && node node_modules/.bin/vp test run --project browser tests/browser/genui.test.tsx`
  through offload to exercise the real plugin bundle, clipped road replies and browser opt-out.
- GenUI's Changes effect creates a new path filter on every render. Mission reuses one parsed result per
  mounted widget until the request changes or a refresh replaces it. When checking a new plugin bundle,
  cap local fixture responses and test success, failure and an interrupted read. Verify that each unchanged
  Changes block makes a single request, a remount fetches again and a lost link displays a fallback.
- GenUI replies use the plugin SDK through `src/paseo/relay.ts`. For a linked lead, check the agent's server
  at send time. Verify with the real button against a fake link in `app/tests/browser/genui.test.tsx` and
  the SDK calls in `app/tests/relay.test.ts`. The live sweep never sends a message.
- To check a missing chat message, hold the reply to a linked send while a GenUI line grows. Check the
  destination, steering behavior, request count and draft separately. A lost reply cannot establish that
  the daemon rejected the message. Never retry automatically. Run the browser project through offload on
  `tests/browser/stream-send.test.tsx` and `tests/browser/send-loss.test.tsx` with a simulated agent.
- When a chat opens, distinguish the catalog still loading from a disabled plugin. Check the approved startup
  and failed startup cases in the GenUI browser test. Compare the first visible alert and first WebSocket close
  with the time of any deliberate reload. A failed telemetry upload alone does not prove a broken socket.
- Check Queue and Terminals from the phone menu as well as from a direct URL. Delay the route asset and the
  first data read separately. The title, back control and loading message should stay visible during both.
  Test a cached tab across a release with a missing route chunk. In the built app run
  `offload -- env APP_INSPECT_SOCKET="$(mktemp -d)/check.sock" bun scripts/check-sw.ts`.
  Give the AOT build probe its own temporary inspection socket too.
- New mission on a linked server needs the app's matching CLI. In the release worktree root run
  `bun install --frozen-lockfile --linker hoisted && bun run build`, then
  `printf 'APP_MISSION_BIN=%s/dist/mission\n' "$PWD" > app/mission-cli.env`. Build the app and AOT as above.
  The mission-app service needs the optional environment file from current/mission-cli.env. Verify the running
  process uses the new path after restart, plus health and the page build. Keep the previous release for rollback.
  Leave the separate release link, installed command and hooks alone.
- Baseline: `offload -- bun test`, `offload -- bunx tsc --noEmit`,
  `offload -- bash -c "cd app && bun run check:plain"` (run with run_in_background).
- Hosted app log: `journalctl --user -u mission-app --since -48h`.
- Health: `bun scripts/health.ts` (limits in the user config dir, mission/health.json); exit 1 = a trip.
- App full check in one offload run: `offload --host <old check host> --pull app/tinker.graph --pull app/tinker.effects -- bash -c 'cd app && bun install --frozen-lockfile >/dev/null 2>&1; bun scripts/embed-client.ts >/dev/null && bunx tinker check --write'`
  (check:style on main reports ~85 files unformatted, not ours: run `bun --bun vp check <files>` on the changed files).

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/bugee --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/bugee` and `mission who`.
