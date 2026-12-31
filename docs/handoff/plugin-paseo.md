# Handoff: plugin-paseo

Mission page `docs/missions/plugin-paseo.md` was accepted on 2026-12-17.

## Start here: handover from mission/app, 2026-12-31

This section is newer than all the rest of this file. Where they differ, it holds.
The human, 12-31 13:48 UTC: "So who's in charge of this move back now. I need a dedidcated and can move everything cleanly back".
Then, 12-31: "Yes, mission/plugin-paseo will be the dedicated owner of the move back".
So the plugin work leaves mission/app and this mission owns it. That replaces their 12-23 word to
consolidate this mission into app, for the plugin work only. mission/app owns the work until the new lead says it has taken it.

### Goal and agreed shape
Mission runs again as a plugin in Paseo. The human's words, 12-31:
- "Are we able to go back to the model where mission is a plugin in paseo?"
- "Let's check the plugin, should be ready, up it to date as it has a lot more features now"
- "Paseo just don't have concept of centralized, so we'll need to get around that"
- "How might we know, yes that's the way actually. I just need worker and a centralized unit"
- "We will offer mission via mcp, so how might that actually work? Check how that work for paseo, and might we use
  paseo connection. So likely we are talking about the reverse connection here from worker back to host"
- "Review with fable then we see the gap to current and the rollout plan"

One home keeps all missions and ledgers. Workers are Paseo hosts that run leads and doers. Home dials the worker, and
the tool calls of a worker's agent come home on that link. No pairing from worker to home: it gives the worker home's
full rights (docs/research/controller.md, option D). The page of this mission is from 12-17: update it with the human first.

### Decided
- Q87, the human, 12-31 13:50 UTC: A. One Claude Opus 5.6 builder does the plugin work, now. DeepSeek keeps the other app
  work. The answer enables nothing live and does not replace the app.
- Reports made while home is away, the human, 12-31: "If that happened, then it's the role of the manager". Read as: no queue on the worker;
  the project manager at home notices the silence, and when the link is back it gets the agent going and settles the report against the ledger.
- Then, 12-31: "Even easier to not work when reporting queued", made softer by: "Yeah, it doesn't need to be strict, just turn by turn to make sure
  report are on." Read as: an agent ends its turn as usual, and its reports are at home before its next turn. No hard stop in the middle of a turn.

- One way only, the human, 12-31, after they saw the ways an agent reaches Mission today: "I don't want that many, because many ways mean it's much harder to the deployment".
  Read as: on home and on each worker there is the Mission plugin and nothing else of Mission's. The plugin gives each agent its tools, and the one connection that
  home opened carries the calls. No broker, no command installed by hand, no token files, no hook files. The broker stays only until the last live lead has moved,
  then it is deleted: that is the last step of the rollout. This replaces "keep the broker for the rest" and F1's "keep the broker for byte streams" as an end state:
  model traffic and previews are not in this rollout.

### Review of the design (Fable 5.2, read only, 12-31): sound with changes
Whole text: evidence plugin-design/review.md, beside the design as reviewed. The app lead read F1 and F3 to F8 in the
source at cee8deab and Paseo 0.22.3: they hold. F2 rests on search summaries of provider terms and is not checked. Nothing was run.
- F1, high. The plugin link takes at most 1 MiB for a request and waits for home's answer on each frame
  (server/linked-mcp.ts:10,70). Right for tool calls, wrong for model streams. Its advice to keep the broker for byte streams is replaced: see Decided, one way only.
- F2, high. AI accounts through home: proven on one machine with one Codex login only. Leave it out of this rollout.
- F3, high. A plugin cannot call the plugin of another host. The controller makes that link (server/linked-leads.ts:58),
  so home is Paseo, plugin and controller. The controller stays.
- F4, high. A worker that does not answer drops out of each read with one stderr line (server/many-port.ts:34). Seen live on 12-31.
- F5, medium. One subscription for each lead, and for leads only (server/mission-link.ts:47). Paseo allows 32 routes for each
  caller. Use one subscription for each worker, before doers come on the link.
- F6, medium. Paseo's web app adds the hosts of a paired daemon by itself, as routed connections. So a chat on a worker
  should open with one pairing. Not run. The phone app is not checked.
- F7, medium. The same plugin on several hosts shows a host picker, and the picked host answers. Two builds: home with
  views, worker with the server part only. Replaced by one package if row H7 passes: see "One way" below.
- F8, medium. A plugin reload needs no daemon restart now, but it reopens each open agent before its next prompt. A plugin is trusted
  code with no sandbox on each worker.
- F9, low. No measurement of tool calls beside a big transfer on one link.

### Gap from today
| Part | Today | Missing | Size |
|---|---|---|---|
| Home and workers | the plugin is off on the live Paseos | current plugin, one package (row H7), enabled | medium |
| One pairing | routed hosts are in Paseo's web app | one proof run with two clients | small |
| Mission's tools | 3 linked leads, all on the older broker path; plugin link on main for leads | the list under "One way", one subscription for each worker, the switch, then the old way deleted | large |
| Worker away | its leads vanish from reads | a state for each host, rows kept and marked | small |
| Views | one text tab | sidebar with questions, missions, leads, doers, open chat | large |
| Previews | nothing built | who may open them, front door | large, later |
| AI accounts | one machine, one login | boundary, terms, streams | large, out for now |

### Rollout order
Each step has its proof and way back. "Human" means it waits for their yes.
1. plugin-check: the plugin from main on one throwaway Paseo. Done on 12-31 at b2a8d061, on main: 32 rows ran, 2 failed, 1 not run.
   All 10 broken versions failed, as they must. Fable passed it on the second look. Evidence plugin-check/result.md and review-b2a8d061.md.
   - Works: install from git, restart, off and on, the desktop panel, lead tools and refusals, hooks. Beside the app nothing is told twice.
   - Failed: at phone width no menu opens the panel (index.client.tsx:6). The sidebar view of plugin-panel must mend it, with rows in place of
     terminal text: at 390 px the board shows under half its width (client/panel.tsx:89).
   - Failed: a chat that only wears a lead's labels, with no birth tag, may write a plain log line (src/mission/ctx.ts:347). mission_note refuses it.
     Decide: ask level 1 for a plain log (server/core/who.ts:108), or change the words "read only" at who.ts:71. Pick: level 1. Row M3 needs it.
   - Two low notes for the next change of scripts/ops-plugin.ts, from source and not run: name the page 127.0.0.1, not localhost, so the cookie of the run cannot
     go to another listener (line 100); and put the good config back before the stop when a signal comes in the broken-config step (line 406).
   - For plugin-live: switch the plugin on first, then run mission-setup. Setup looks for the plugin's folder only (bin/setup-lib.ts:70),
     and a Claude lead with the plain stop hook is told the road reminder twice. The live hook was not read.
   - Low: the panel opens on the mission written last (server/view.ts:47), and the reminder shows as the human's message (server/plugin.ts:346).
   - 14 gaps against release 52, in order, in plugin-check/gaps.json. First: answer a question, open lead and doers, missions of all projects, linked hosts.
   - Not proven: a real Claude or Codex session, linked hosts, push notices, the phone app, release 52's own binary.
2. Worker to home, the core: rows M1, M2, H4, then M5 on two throwaway Paseos, before anything else is built. The human, 12-31, on this proof:
   "The point is backward communication". It needs no paired client. On the plugin link, for leads only until step 9.
3. plugin-home, row H3: a client paired only with home lists a worker's agent, opens the chat, sends, gets a reply.
   It can sink the shape of the views. Then a second client paired with both, and each side dropped and restored.
4. Stream probe on scratch: 2 MB request, 10 minute stream, cancel, a 50 MB transfer beside it, on the plugin link.
   Needed before previews or model traffic, not before the steps below.
5. Show a worker that is away. Way back: revert. Human: it changes command output.
6. The other rows of plugin-mcp and plugin-home on scratch.
7. plugin-panel on scratch: the sidebar view, from the one package (row H7).
8. Home plugin on, live, read only. Way back: disable it. Human.
9. On scratch: one subscription for each worker, and all that only the old way carries today (the list under "One way"): doers, reviewers, the hold at turn end,
   the guard, senders. The doers' part may come right after step 2, as doers report home too.
10. One live worker, all of it: its leads, then their doers. Way back: the broker, still there. Human (p-ask-switch).
11. The other workers, one at a time. Way back: the same.
12. More views, one at a time. The app stays until the human retires it.
13. The old way is deleted: the broker and its pool, the lead port's token paths, the installed command and hook files, the token files on each worker, and their tests.
    First show that no live lead, doer or sender uses it. Way back: revert the commit and start the broker again. Step 12 need not be done first.

### One way: what the plugin must carry before the broker can go
Read in the source at a5e5faea and in Paseo 0.22.3, nothing run. "Broker" is server/broker.ts, host-broker.ts, pool.ts and the paths of server/lead-mcp.ts.
| What | Broker today | Plugin link today |
|---|---|---|
| Lead's tools and shell command | yes | yes (server/plugin.ts:170, plugin-shim.ts) |
| Lead's checks, run on the worker | yes, in a terminal | yes (mission.check, server/plugin-check.ts) |
| Granted MCP servers | yes, any size | leads only, 1 MiB for a request |
| Doers | yes: on the lead's token (x-mission-doer) or their own (/doer) | no: linked tools go to role lead only (server/plugin.ts:302), and server/remote-doer.ts:31 refuses a plugin token |
| Reviewers and their verdict | yes (x-mission-role) | no |
| Hold at turn end (a lead that stops with no WAITING line) | yes (mission/hold, server/lead-mcp.ts:634) | no: the plugin's nudge reads the worker's own config, which does not know the mission |
| Guard, and rules after a compaction | hook files that mission-setup --host puts there | only for a lead in a private home (server/isolated.ts:194) |
| Senders (a machine's token that may only send) | yes | no agent, so no plugin tool. Find who uses one first; pick: drop it |
- The hold needs nothing on the worker: home sees the turn end (next part) and sends the message itself.
- One package can serve home and worker for the server part: home is the one with the ledgers and the links, a worker has neither. Paseo compiles a client part when the file
  is there (plugins/compiler-build.js), with no switch by role. With the same plugin on several hosts Paseo shows its screens and sidebar items once, with a host picker, and the picked
  host answers (paseo-plugin SKILL.md:660). So on a worker the plugin answers "Mission is kept at home", or its client part adds no view after it asked its host. Neither was run: row H7.
  Its text does not say if a sidebar view gets the picker too. If H7 fails, two builds from one source is the way back.

### Home watches the workers through Paseo
The human, 12-31: "Is that possible that the main mission can observe to the traffic in workers via paseo?" Yes, by source. Paseo does it itself between linked hosts
(agent/host-operations/internal/remote-observation.js), and the app does it for its lists and chats (app/src/paseo/bridge.server.ts:595,820). Nothing was run for this use.
- Covered, for leads and doers alike, as they are plain agents with labels: a turn that ends, fails or is canceled; an agent that waits for a permission; an agent that is archived; a dropped link.
  One observeAgents for each worker gives the states. At a turn end home reads that chat after its last place (fetchAgentTimeline). No tool, signal, report item or ping of ours, no code on the worker.
- After a drop Mission must open the watch again itself: a routed client does not dial again. It then compares lastSettledTurnId and reads each chat from its last place, so turns that ended meanwhile are found.
- Not covered: what an agent says is text, not a ledger line. Ledger lines come only from direct Mission calls. A refused call shows as an error in the chat, so home can see
  that a report was lost and the manager gets the agent going (row M5).
- A linked but silent worker: Paseo's own check on the link pings 10 s after the last one, waits 15 s, and drops the link after two misses in a row. So about 40 to 50 s, then the state is offline.
  Any traffic counts as alive. A Paseo whose main thread is stuck fails it too. If 50 s is too long, home can call Paseo's own ping (DaemonClient.ping) every 5 s: still nothing of ours on the worker.
- All workers away at once: look at home first and wake nobody. mission/mediator-2 found four such moments on 12-31 (06:11, 06:32, 18:50, 19:47 UTC, 71 to 114 s), and in all four
  the home Paseo itself stood still. Only 19:47 has a proven cause, the reload of a 299 MB session. The app lead read its notes and did not measure again.
  Source: ledger mission/mediator-2, legs role-restart and goal-loop; the follow-up is its leg big-session-stall. Row H4 tries it: home stands still, no agent is woken.
- Lost against pull: a report made while home is away is not kept as a report, only as a refused call in the chat; the agent must write it again. A rewind before home has read takes the text away, as with pull.
  A dead Mission plugin on a live worker is not seen by the watch, but it ends the call link, which home does see.
- Pick of the app lead: direct calls for the ledger and this watch for turns and states. Leave out pull, the report items and our own ping. Row H4 proves it, with the link dropped during a turn end.

### The proof to pass: worker to home first, home to worker, roles, files, one shared machine
The human, 12-31: "Need the sure work proof - central one to worker - worker report - worker machine might have both pm
and leader and doer? - shared resources, files etc".
These rows are the acceptance of plugin-home and plugin-mcp. The list was proposed by the project manager, and the app lead split it over the legs and
marked what is not built. None of it was run. The new lead decides how to build it.

Rules, for each row:
- One throwaway home, two throwaway workers, made-up missions. The client is paired only with home, except where a row says otherwise.
- It runs on the plugin link and passes three times in a row. The broker path goes away, so it needs no proof of its own.
- It has a broken version that must fail. A row with no failing control does not count.
- The same list on one real worker with one test mission comes after, and waits for the human's yes.

**plugin-mcp, worker to home: the core, M1 and M2 first**
- M1 The lead and the doer write a note, a leg and a check result: each is in home's ledger once, also when the call is cut.
  On the plugin link this holds only for leads today (F5). Doers use the broker path until step 9.
- M2 Home down: a clear refusal, never a false "saved". Home back: the next call works with no restart.
  Known from source, not run: with the link down a new call is refused and kept nowhere ("home disconnected, call not sent", server/mission-link.ts;
  the broker answers 503 after 2 s, server/broker.ts:21). Only a call already sent is held, in memory, for up to 120 s.
  So a report made while home is away arrives only if the agent tries again. Prove that as it is.
  Build no queue on the worker. The human, 12-31, asked if a worker should keep such reports: "If that happened, then it's the role of the manager". Row M5.
- M3 Each call is recorded under its own agent. A doer cannot act as lead, a lead cannot write on another mission,
  a manager reaches its own project only, and a retired agent is refused.
- M5 Turn by turn, the reports are at home. Cut the link while a lead and a doer on the worker report. Each may end its turn. When the link is back, the project manager
  at home gets them going, and before their next work every report of that turn is in the ledger once, in order.
  Step 2 of the rollout, after M1, M2 and H4. Not built: today a refused call is only an error text.
  Try also a report whose answer was lost but whose line did land: it must not be written twice.
  The broken versions, each must fail: a next turn does work while a report is missing at home; the manager does not get them going.
  The manager must see silence as silence, not as "no lead": today that is one stderr line (F4, row H5). The wake by time is goal-loop of
  mission/mediator-2: ask for its state through the project manager, do not build a second one.
- M4 Evidence made on the worker opens from home, and its sha256 matches the ledger. Not built: only host, path and sum come home (server/remote-check.ts:68).

**plugin-home**
- H1 Start a lead and a doer on the worker and send 20 messages: each arrives once and in order.
- H2 Cut the link in the middle of a send: it arrives once after the link is back, or home says plainly that it did not.
- H3 From the client paired only with home, open the chat of the worker's lead and of its doer, send, get the reply. Step 3 of the rollout, after M1, M2 and H4.
- H4 A turn that ends, a question for the human and a stopped agent each reach home, once. Step 2 of the rollout. Try it also with home away when it happens.
- H5 A silent worker: its rows stay, marked away with the last read time, never "no lead". Not built (F4), and it waits for the human's yes on command output.
- H6 Two missions and all roles on one worker at once: each agent is in the list with its own mission, role and host.
- H7 The same package on home and two workers: one Mission view, from home. A picked worker says that Mission is kept at home and never shows an empty board.

**Shared by both, files.** A leg of its own is cleaner; it needs neither link to start.
- S1 Two agents change the same file, each in its own worktree: no work is lost, and Mission names the overlap before the merge.
  Today the overlap shows only as a merge conflict (src/mission/doer-cmds.ts:711).
- S2 A file outside git that another machine needs is copied by a named step with a sum. Not built.
- S3 Kill a worker for good and list what is lost. Nothing pushes a branch after a turn (evidence app/smoke/result.md, row 9).
- S4 No login, key or personal setting goes with the files.

**Shared by both, one machine**
- R1 Two missions run heavy builds at once while tool calls, messages and the agent list go on. Set the limit in seconds first, then measure.
- R2 A limit on heavy jobs for each machine, with a lock that a dead holder cannot keep. Not in this repo.
- R3 A large file transfer beside tool calls stays inside the limit of R1. This is the stream probe, step 4.
  On 12-31 the link to a real worker gave no answer three times in an hour while its disk was near its limit. Same time, not proven as the cause.

A project manager on a worker is not possible today: `mission reporter` starts at home only (src/mission/lead-cmds.ts, cmdReporter).
The project manager is asking the human if it belongs in the first proof. Until they answer, leave the manager out of H6 and M3 on the worker.

### Legs that come over from mission/app
Read each with `mission leg show mission/app <leg>`: the notes hold the human's words and the findings.
The new lead makes them on its own road, and then tells mission/app through the project manager. App cuts its copies only then.
- plugin-current with plugin-builder (answered), plugin-design (reviewed), plugin-check (done), plugin-home, plugin-mcp, plugin-panel, plugin-live.
- p-ask-switch, p-live-panel, p-recover. This mission's road still has them as ask-switch, live-panel, b-move.recover.
- Proposed with them, as they came from here on 12-23: p-b-move, p-smoke, p-rules-linked, p-proof, p-isolation with
  p-accounts, p-hosts, p-iso-switch, p-iso-seen. Compare with the old legs here: do not keep two of one.
- Streams parked here since 12-24: smoke.all, clean-home.inputs, b-move.cut.

### What stays with mission/app
Release 53, app-overlap, app-writers, release-main-drift, doers-in-list, engines, quality, upgrade-all, the DeepSeek builder and its
quota check on Jan 4, and the app itself. migrate stays too, and p-recover waits on it: ask through the project manager.

### Open questions for the human
Ask each when its step comes near, with the proof. None is answered yet.
- Show an away worker in command output? Pick: yes.
- Leave AI accounts through home out of this rollout? Pick: yes.
- A standalone Paseo as a worker? This page excludes it. Pick: not now.
- Plugin on at live home (step 8), then on one whole worker (step 10, p-ask-switch)? Pick: yes, each after the steps before it.
- Direct calls and the watch, in place of pull and a ping of ours? Pick: yes, see "Home watches the workers through Paseo". If they keep pull, this is what was found. The human, 12-31: "So, how is the protocol, might we make it
  pull model? From sub machine back to centralized host?" The project manager asks this one. No build before the answer. The app lead read Paseo 0.22.3 for it, nothing was run:
  - It can work. The worker's plugin writes a report as an item in the agent's own chat (timeline.append). The chat is in the worker's database, outlives a restart, and
    a compaction does not remove rows. Home reads after its last position. The same way serves leads and doers.
  - Count each report by an id of its own, not by epoch and seq: the same item written again gets a new seq, and a restored database can use a seq twice.
  - A rewind takes unread reports out of what home reads. Home sees that a rewind took place, not what was in it.
  - Home keeps a call id for about a day or 500 calls (server/link-calls.ts). Pull needs its own lasting position for each agent, saved after the ledger line.
  - Reading a whole chat is up to 200 rows or 512 KB a page, tool output too. Let the worker's plugin read its own chat and return only reports.
  - Only notes and log lines fit. A leg change, a check, a question and each read need home's answer at once and stay direct.
  - An archived chat takes no new report, so home reads it once more before it ends an agent.
  - Timing. The human, 12-31: "Oh so it's all pull, is there anyway that the mission can be more proactive, signal is fine, otherwise a ping every 5 minutes?",
    then the correction: "I meant 5 seconds". Proposed: a ping every 5 seconds is the only mechanism at first; the signal below comes later, if 5 seconds is too slow.
    One ping for each worker over one connection, never one for each agent. The answer: a boot id of the plugin, and for each agent the newest report number and its state.
    Home reads reports only when a number moved, and at each reconnect. A new boot id or a lower number means: read again from the last position.
  - The plugin can answer from memory. Paseo's path for a plugin call reads no database and no chat, and logs a line only when the call is slow (session.js:2451, plugins/runtime.js:597).
    The plugin gets each number when timeline.append returns, so it reports only what is stored, and gets states from its hooks. After a plugin start it must read each agent once;
    until then it says "not ready", never "no reports".
  - Cost, reckoned and not measured: 17,280 pings a day for each worker; at 1 KB both ways about 17 MB a day.
  - A full disk still delays the ping: Paseo runs its database on the same thread that answers calls (database/internal/daemon-database.js:47). So send the next ping only when
    the last one ended, wait up to 30 seconds, and show "slow" first. Show "away" when the link is down or nothing came for 30 seconds. Measure it in row R1 with two heavy builds.
  - Later, if needed: one subscription for each worker can carry a signal at turn end and at each written report (F5). The signal holds no report. agent.turn.after runs for every agent on that Paseo, also when a turn fails or is canceled, and the plugin picks
    Mission's leads and doers by their labels; home checks each agent against its own records. It is a new subscription: mission.link takes one agent and stays as it is.
    A plugin reload ends the subscription, and a turn that ends in that gap gives no signal: home subscribes again and reads.
    Doers still need the report tool: today the plugin gives its tools on a worker to linked leads only (server/plugin.ts:302).
- A project manager on a worker: in the first proof or not? The project manager asks this one.
- The exact Start and Retire words for p-recover. See evidence app/parked/list.md: do not replay the old commits.

### Branches and evidence
- Builder's branch: m-app-d2 at b2a8d061, all of it on main. Its older tip 4b32f11d is kept as mission-app/d2-before-plugin.
- Old tip of this mission, e732f685: branch plugin-paseo-1223. recover-wip 53ef3cc4 and isolation-wip ad233eb2 are for reference. Their isolation
  changes are on main. mission-app/smoke 8d201e9a has the stricter matrix.
- Evidence: plugin-design, plugin-check, app/smoke, app/parked, app/same-machines.
- Traps: the scratch matrix needs a Paseo 0.22.3 server directory. The Doer line of the mission page names an agent that is gone.

### The builder: can it come over?
Its branch, commits and evidence can, as they are. Its registration cannot: Mission lets only the mission an agent was
born in take or end it (src/mission/doer-cmds.ts, doer.adopt). So the clean way is:
1. Done on 12-31: the builder finished plugin-check for mission/app, pushed its branch and rests. It is checked and on main.
2. The new lead starts its own Claude Opus 5.6 builder from main and gives it the next leg.
3. The app lead stops the old builder. One plugin builder at a time, as Q87 A says.

## Transfer to mission/app, 2026-12-23

This section supersedes the older progress notes below. The human approved b-cut
and planned migration for main only. No deployment, account change or live move
follows from either approval. The human retires this mission after app accepts it.

- b-cut is on main at 4022a363. In server/remote-check.ts an old plugin or a
  wrapped error without the Mission prefix can produce "may have run" after 90s.
  Check the remote result before retrying. The historical branches ship-bcut
  (1fa5067c) and bcut-trial (4b0a7812) need no further merge.
- The human approved `mission migrate <project/slug> --host C` on 12-23.
  It landed in 2a626d77..64097cc4. The old tip m-plugin-paseo (e732f685)
  remains the recovery base. Main now blocks a start after an interrupted
  token hold (484d4407), resolves mission names (dd0d3b01), and checks
  destination profiles including Codex auto-review (367d98ea). See src/mission/lead-cmds.ts,
  server/lead-tokens.ts and scripts/ops-migrate.ts. Both offline host variants
  passed preflight refusal, rollback, successful move and send exclusion.
  Runs iip4Zc and M5ZZkD passed all six rows before the last remote-doer
  roster change. The final root run passed 1,631 tests. Both builds and
  Tinker checks passed. The full app suite passed before the test-only hover
  fix, then its two updated browser tests passed separately.
  Review the schedule match by slug across projects, concurrent --finish,
  failed token revocation and the first-turn heuristic (ten minutes).
  A held note still waits for the send lock and the mediator acquires a
  shared lock on each look. Preflight reports login choices. It does not transfer a grant.

### Remaining work and approvals

- **b-move / b-move.recover**. The human wants an explicit start on a different
  host to recover a lost lead. Replay only e732f685..53ef3cc4 from recover-wip
  onto shipped migration. Review server/lead-mcp.ts, server/host-start.ts,
  src/mission/{lead-cmds,board}.ts and test/tinker/migrate.test.ts. The original
  scratch recover and recover --managed runs passed six cases each (Mrl97A and
  buHTlp). Repeat after rebase. Check two failures five seconds apart and at
  least two minutes unseen, rollback, and retire cleaning only the parked lead
  when it returns. Verify an unpinned start never recovers. A partitioned lead
  may still push. Fetch before pushing and never force. Only pushed work follows.
  Review the exact start and retire output with the human before shipping.
- **isolation / clean-home / iso-compact**. Meet all five checks in
  docs/missions/isolated.md. The isolation-wip comparison is complete.
  Keep the private root explicit in scratch only.
  server/isolated.ts and test/isolation-inputs.test.ts cover private settings
  and linked inputs. The Claude guard and compact hook (be7d0b43) passed
  scratch turns including an alias and a negative control. Both private shells let a reporter read its own project board
  at open and after compaction. Recheck Pi parent instructions, project MCP,
  managed settings and Codex hook trust with the actual harnesses. Missing
  harnesses remain untested. Get approval for the remaining isolation changes
  before shipping. Keep the separate live switch off.
- **accounts**. server/rotation.ts and scripts/ops-native-switch.ts cover
  scratch rotation. Exercise one turn per authorized account and login method.
  Real account coverage is outstanding. Each shared grant requires the user's
  explicit account and destination choice. Other accounts sign in separately.
- **hosts**. scripts/ops-matrix.ts and scripts/ops-claude.ts exercise scratch
  launches. Compare instructions, skills, tools and guards on each installation
  against project requirements. Inject the same unexpected instruction and
  missing guard on both as negative controls. Real parity remains unproven.
  Scratch checks require no live approval.
- **iso-switch / iso-seen**. After clean-home, accounts and hosts pass, obtain
  separate human approval to enable live isolation in server/isolated.ts.
  Then have the human observe a real lead start in the app and record the
  result. Neither enabling nor observation is complete.
- **smoke**. Row 8, isolation, remote checks, restart and move cases have
  individual scratch results. Run all ten rows in scripts/ops-matrix.ts on
  both installations together, including link loss, a standalone negative
  case and byte equality on rows 2–4. Verify recovery keeps the first ledger
  verification, road, notes and handoff. Capture row 8 and the down board
  in the app. No new approval for scratch. Full combined proof is outstanding.
- **proof / ask-switch**. The human wants to see a real mission move in the
  app. Obtain a yes for the real trial and a separate yes for installation
  and removal of the broker path. Before any real move, update the home daemon
  and CLI together. Older code can discard held tokens in server/lead-tokens.ts
  and invalidate rollback. Check both installations' capabilities and current
  leads before removing the old path. Offline tests cannot establish this.
- **live-panel**. The human approved taking reverse-inspector's panel.x
  check. Keep mission-test disabled until the approved switch. Once enabled,
  run the check below against server/plugin.ts and client/inspect.ts and
  record its result. The live response remains unverified.
- **end**. Compare results with docs/missions/plugin-paseo.md, particularly
  the human observation and the two distinct switch approvals.

### Runtime inventory and checks

The doer finished and left the ship with the lead. A post-run process scan
found no matrix processes and no plugin-paseo user timer was listed.
Scratch daemons, mock providers, scheduled test work and terminals are
disposable. Keep none running between runs. No dedicated persistent test
account or timer is required. Leave existing user accounts and live services
alone. Keep the external matrix wrapper, reaper, proof script and offline npm
cache. Refill the cache when dependencies change. Use a private scratch ledger
and config for every run. Never stop the shared controller during cleanup.

Run the external matrix wrapper one mode at a time with migrate, migrate
--managed and, on the recovery branch, recover and recover --managed.
Set MISSION_DAEMON_SERVER to the wrapper's private server directory with
Paseo 0.22.3. The installed 0.22.4 did not match this checkout.
The wrapper runs scripts/ops-matrix.ts and reaps its own processes on exit.
For the live panel after approval, run

```sh
curl -s --max-time 8 --unix-socket "$XDG_RUNTIME_DIR/mission-plugin/inspect.sock" \
  -H 'content-type: application/json' http://inspect/ask -d '{"what":"where"}' |
  jq -e '.kind == "answered"'
```

## Goal
Run Mission to Mission through the two integrated Paseo daemons. Home owns the mission
state and grants. The other Mission controls the checkout, account and lead launch.
When a host is down, the human moves the mission to another Mission installation.
The next lead uses the central ledger, road, notes and this file, losing at most unpushed work.

## Done
- Mission page accepted 2026-12-17 (56d5d73). Four rewrites at the human's word: outcome first, no made-up parts
  (API key rotation cut), many Paseos plus the move.
- Read Paseo 0.21.3's plugin SDK: `agent.open.before` sets tools, appendSystemPrompt, env, mcpServers;
  `terminal.create.before` sets env; subscriptions can push; `invokePluginRpc`/`observePluginRpc` on the client;
  no skill hook. Facts with paths on leg research (`mission leg show mission/plugin-paseo research`).
- Leg gaps done: `scripts/ops-matrix.ts` (`bun run smoke:ops`), a scripted ACP lead `test/ops/probe-agent.cjs`, no
  model. 12-17: pass 1, 10; FAIL 2-6, 9 (the plugin does not install), 8 known; skip 7. Codex review fixed (a575844).
- Leg b-pack done (269471f): src/mission is the workspace package `mission-core`; the plugin's build copies it into
  node_modules. Installs from git on 0.21.0 and 0.21.3: `paseo plugin install <git url> --id mission-test --home <h>`.
  Installed and disabled on the two local daemons. The human installed on both remote hosts. Their enabled state is unknown.
- Research (477d879) passed on 0.21.0 and 0.21.3. Home got a push through a host route and sent a reply.
  The scripted ACP lead got PATH and listed the test MCP tool. The plugin exposes registerProvider.
  The test uses the scripted provider from the daemon config. It needs no model.

- The link test (9108f9c) passed on scratch servers. Research and b-link reached main at 1a2cb30.
- Host readiness (b05c68a) reached main at 5fe00fd. Doctor and the tab report the same link states.
  They use a temporary subscription. They support mission and mission-test.

- The lead tools reached main at 9f553b2. The rebase changed 893dd27 to 227015d with the same patch.
- publish-home (12-22): codex was logged out after the daemon restart; the cross-review was a Claude subagent, by the lead's call.

## In flight
The human chose integrated Paseo on both ends on 2026-12-17 to control environment
integrity. This supersedes the earlier standalone plugin target. Keep the existing
Paseo transport. The default scratch matrix already starts Mission daemons. The
`--paseo-cli` probe does not establish readiness for this path.

Managed peer verification reached main at 070bb58. A fresh `mission daemon start` records the new
supervisor's PID and start time. Starting against an existing process never adopts it.
The plugin compares the record with the daemon lock, socket and disabled skill sync.
Doctor and the tab require this check, the linked skill, tool names, hook and RPC
contract, the tools version and an actual link subscription. Each endpoint must match
the caller's expectations independently. An older running daemon needs a scheduled
restart with the new CLI and plugin before it can pass. Do not restart live daemons.
Verify worker restarts in scratch before a switch. The digest covers tool names.
Changes to a tool's input schema alone would need a separate compatibility check.

For scratch cross-host starts only, set `MISSION_MANAGED_PEERS=1` on the command.
`new` and `start` verify home and the target before minting a token or creating a
checkout. They recheck after checkout and require the controller's subscription.
The managed path never installs the broker shim or hands out broker MCP credentials.
Leaving the variable unset preserves existing starts. Running leads are unaffected.

This detects configuration mistakes on trusted hosts. It cannot attest a hostile
machine or prove the final provider context. `cmds/daemon.ts` can still carry over
live config and plugin settings. Check the effective session against the project
and Mission requirements even when both hosts agree.

The human combined mission/isolated into this mission on 2026-12-17. The six original
commits through 94d91a2 are ancestors of main. Mission retired the isolated lead
with no open streams. This is the only lead for both.
Follow [the isolation criteria](../missions/isolated.md) and [original scratch findings](isolated.md).
The scratch hook tests exercise provider names and a child environment. The isolation
matrix runs one ACP script as two provider configurations on each of two local
Mission daemons. Each ordinary control sees a personal marker file and variable.
The fixture sets the isolation root only in the staged plugin.

The isolated lead starts clean. After the first turn checks, the harness writes a
marker in its private home. Paseo reload must start a fresh process, issue
`session/load` for the same native session and find that marker. A provider switch
must start a third process with `session/new`, a different session and a different
home without the marker. Switching back must create another new session in the
first provider's home with its marker intact. On each switch a unique handoff
message must reach the new process and the turn must finish before the next check.
Each phase checks the provider argument, expected home and absence of personal
markers. The command and MCP probes must answer from the process opened for that
phase. The scratch daemons share one machine. The harness checks the active
provider PID with signal 0 and waits up to 15 seconds for the previous PID to
disappear on reload and each switch. It checks the last PID after archive for
both the isolated leads and the ordinary controls.
Each phase sends a unique prompt, refetches the last 128 projected timeline entries and
requires every checkpoint reply in order before checking the command and grants.
The exit and timeline checks are on main. This covers the displayed history.
Only unit tests exercise the history-only open hook. The separate native Codex
check below measures replay on reload. Real memory and sign-in remain unverified.

Codex CLI 0.178.0 refused a missing explicit `CODEX_HOME`. The isolation wrapper
now creates that private directory before launch and keeps existing state on reopen.
The optional prompt check runs the installed Codex CLI as a child of each scripted
ACP process. Home uses a clone and B uses a linked Git worktree at the same
revision. They share a project instruction and a skill. A decoy instruction
and skill sit above both checkouts. No prompt may include either decoy.
Each daemon has distinct synthetic personal instructions in `AGENTS.md` and
`config.toml`, and distinct skills in `.agents` and `.codex`. The controls must
show their own four personal markers plus both project markers. The isolated
children must show only the project pair at every phase. This checks a fresh
Codex prompt in the inherited environment. This mode and the private home fix
are on main. Both Codex checks verify the Git layouts before starting agents.
Outside a Git boundary, Codex also discovered skills in an ancestor directory.
These results apply only to the tested Git layouts.

The separate offline turn check uses the native Paseo Codex adapter and real
Codex app-server. A loopback fixture plays the model and returns a unique reply.
On each daemon the control must send the project and personal markers and no
Mission lead instructions. The isolated lead must send just the project markers,
with the local lead introduction on home or the linked skill on B in the
developer instructions. After reload its next request must also include the
previous assistant reply. Each reply must appear in the agent timeline. The
launcher puts its PID in the local URL and replaces itself with Codex. The
fixture checks the executable, a different PID after reload and exit of each
replaced or archived process. Any refused request fails the run. This check
is on main and covers one reload per lead on two local daemons.

The original `--codex-tools` check adds two calls to each lead turn, before
and after reload. The fixture asks Codex to read the home road and call the
granted ping tool. Only home has the random road marker. Each ping returns a
fresh receipt. Both must appear in the corresponding tool result for that
call ID. Controls must see only Paseo among MCP servers. Leads must also see
the home grant and no other MCP server. If the scratch agent requests permission,
the harness allows only a single matching Codex tool request once per call and
records which calls needed it. With Codex CLI 0.178.0 all eight calls needed
approval. Check the intended permission settings before any live switch.
The fixture expects that version's `mcp__paseo` and `mcp__probe_mcp` names.

The withdrawal and recovery check on main removes the grant after reload on each
daemon. The same Codex process must call its cached ping tool and return
a tool call error with HTTP 403 for that call ID. Any ping reaching the
scratch server during this turn fails the run. The lead must then read
the home road while the grant is still absent. The harness restores the
scratch config in a finally block. Without restarting, Codex must then
read the road again and receive a fresh ping receipt. Both daemons passed.
All eight additional calls required one-time approval, including the two
that the proxy denied.

The in-flight check on main also tests a request before headers. On reload
the scratch server holds its response for the full 15-second withdrawal
window, spanning three grant checks. The granted ping must still succeed.
On the next turn the server withdraws the grant only after receiving
the ping, before sending headers. It must observe the proxy disconnect
within 15 seconds. Codex must report HTTP 502 for that call without a
receipt and still read the road. The same process must then pass the
403 and recovery checks above. Both daemons passed with Codex 0.178.0.
All 20 calls needed one-time approval. The error wording is version
dependent.

The `--codex-stream` check on main withdraws the grant after Codex receives
the response headers and the first server-sent event. The scratch server
sends a JSON-RPC ping with a fresh ID inside the open tool response. Only
the matching client reply starts the 15-second hold or withdrawal. In the
granted control the original call must return a fresh receipt after the hold.
On withdrawal the server must see the connection close within that window,
and Codex must report a closed transport for the matching call without a
receipt. The same process then reads the road, gets HTTP 403 on the next
attempt and regains access after restoration. Both scratch daemons passed.
This covers an open response awaiting its final result. Mid-payload cuts
remain open.

The `--codex-switch` check on main changes a scripted ACP lead to native Codex,
reloads Codex and returns to the scripted provider. It checks both ordinary
controls before the isolated lead. Only the queued switch sends the first
Codex prompt. The loopback model must see the unique handoff, project markers
and expected Mission instructions. A fresh Codex process must replay the
reply on reload. On return the ACP probe must find that second Codex reply in
the actual prompt. The handoff must exclude personal and ancestor markers,
including in the scripted prompt check. The probe reports the match without
recording the prompt. Its private state must still be there, and the timeline
must retain both providers' checkpoint replies in order. This covers the
displayed history, Codex replay on reload and the last reply on return.

The ordered handoff test checks pairs of synthetic user messages and
assistant replies in provider input. The first Codex request must include
the four earlier ACP checkpoint messages before the new prompt. On reload
it must include those four and the first Codex pair. The return prompt
must include all eight messages before the queued handoff. The probe reports
the number matched in order. This checks selected text in a short conversation.
It does not require exact formatting, original role boundaries or absence of
duplicates. Full transcript transfer remains unverified.

The `--native-switch` check on main runs a Claude alias, Codex and the same
Claude alias again on each scratch daemon. Each adapter gets its own
ordinary control. Both use native CLIs with loopback model fixtures.
Only the queued switch sends the first prompt to the receiving provider.
Codex must see four prior checkpoint messages on switch and six on reload.
Claude must see eight on return and ten on reload. Reload also requires
the previous answer in an assistant message. The projected timeline must
contain the six checkpoint replies once each, in order. The prior process
must exit after each transition and the last one must exit after archive.

Each isolated request must keep its provider's project markers and Mission
instructions and exclude both providers' private and ancestor markers.
This measures a short synthetic exchange on one machine. It does not check
tool history, long conversations, real model behavior or account changes.
The round-trip test writes a rule containing a fresh random marker
into the scratch checkout just before the return to Claude. It writes
another before reloading Claude. Each request must include the new marker
in its input, so replay of old messages alone cannot pass. These extra
files under `.claude/rules` disappear with the scratch checkout. This
checks new rules on those two opens. It does not show whether every
original rule or skill was reread.

The launch check ties each native request to a PID and a digest of
the launcher's HOME. The scratch wrapper checks that the physical home
lies under the scratch root and that CLAUDE_CONFIG_DIR or CODEX_HOME
points to the expected physical subdirectory. Each fixture checks the
digest against the control home or the private home for the daemon,
agent and provider. A folder left by an earlier launch cannot pass on
its own. This measures the two paths at exec. It does not establish what
the process reads later or verify other environment variables.

The `--claude-turn` check uses Paseo's Claude Code adapter with a
loopback Messages fixture. Ordinary controls must see their own synthetic
home rule and skill, six rules above the checkout, and the project's
CLAUDE.md, skill and rule. Both the clone and linked worktree have a
parent with brackets in its name. Isolated leads must keep the project
markers and only the expected local or linked Mission introduction.
Neither host's home or parent markers may appear anywhere in a lead request.
The final user message must contain the fresh prompt as a text block.
Claude Code can put a system block after that message. On reload a different
Claude process must send the first answer as an assistant message. Each
new reply must appear on the timeline. Check process exit on reload and
archive on both scratch daemons. This covers synthetic instructions and
skill descriptions. Skill execution, real models, accounts, two physical
machines, Claude tool calls and other provider combinations remain open.
The parent-rule fix on main covers the built-in `claude` provider and aliases.
The `--claude-alias` check repeats the same controls and reload with
`spruce` at home and `cedar` on B. Each directly extends `claude`.
The plugin reads the launching daemon's provider declaration on each
isolated custom open, including history. An alias keeps its own private
home. A failed lookup blocks the open. A missing or unknown base gets
exclusions as a precaution. Explicit ACP and other known non-Claude
bases skip them. Claude Code run through an ACP adapter is outside this
check. Arbitrary wrappers can ignore Claude settings.
The plugin sets `claudeMdExcludes`
in the isolated Claude home's settings.json. It covers CLAUDE.md,
CLAUDE.local.md, .claude/CLAUDE.md
and .claude/rules/** in each directory above the resolved checkout.
An existing settings file must already have the same exclusions or the
open fails. A failed interactive reopen also closes the linked command.
A move to a different parent may therefore need a fresh private home.
The plugin leaves existing settings and saved sessions
intact. This limits automatic instruction loading. Files remain readable.
The test checks for a clean outer parent path once at startup and seeds
rules inside the scratch tree.
canary sources (12-21, `--claude-turn`, `--claude-alias`, `--native-switch`, Claude CLI 2.1.353):
the scratch's own personal settings (never the human's) open the parent to the ordinary control:
additionalDirectories, enableAllProjectMcpServers, outputStyle, and approved external imports in
its .claude.json. Its model then uses the parent skill and command (Skill) and agent (Agent).
- Positive, then absent for the lead: hidden rule files (.claude/rules/.hidden.md, .deep/rule.md),
  an `@` import in the parent CLAUDE.md, and a real MCP server in a parent .mcp.json. No request of a
  lead got any of them, or any marker of the other host, on start, reload, compaction and switch.
  The scratch requires these four positives on each host, and scans every lead request.
- Found and fixed: a parent .mcp.json reached an isolated lead. Claude loads .mcp.json from each
  folder above the checkout and starts its servers in a Paseo session with no approval; no user or
  project setting turns that off (allowedMcpServers is managed only). The open of a Claude lead now
  refuses a .mcp.json in any folder above the real checkout path (server/isolated.ts claudeSettings),
  and the launch wrapper checks the same paths again at each launch, since Paseo can restart Claude
  inside a session (exit 78). A file made between that check and Claude's read is a race. The
  checkout's own .mcp.json stays project input; a lead opened in a subfolder of its checkout would
  refuse the checkout's (leads open at the checkout root). The scratch shows the refusal on home and
  B; the clean lead turns after it ran once the parent .mcp.json was removed.
- No positive control in this setup: a parent skill, command or agent (with additionalDirectories,
  Claude answers "Unknown skill" and has no such agent type), an output style named in settings,
  and a parent settings.json hook. --add-dir is another path that can load skills, commands and
  agents; Paseo does not pass it, and it was not tested. A lead in mode auto cannot run Agent offline (its safety check needs
  the real model), so only the control uses it. Machine-wide (/etc managed) files stay untested:
  they need root.

The first probe found no `mission` on the local lead's PATH. The plugin now gives
isolated leads a private command using the plugin's runtime. On home it accepts
`road`, `rules`, `ledger` (read only), `open`, `log` and `close` for the verified mission.
The linked command still routes to home. Both scripted children must run `mission road`
and read the leg seeded only at home. The controls must see PASEO_HOME, and the leads
must receive neither PASEO_HOME nor any MISSION variables at launch. Checks get
`MISSION_IN_CHECK=1` so the command refuses writes from a check. This prevents
accidental writes. The check itself can unset the variable. If a long check runs
past the shell's 125-second wait, exit 75 means the outcome is unknown. Read
the ledger before retrying. A reopen without the lead role or a verified local
checkout revokes the old shell.

The isolated local lead gets a private proxy for granted HTTP MCP servers on
home's loopback. It checks the project, mission grant and endpoint on each call
and every five seconds on an open stream. The upstream receives neither the
session bearer nor cookies. The proxy waits up to 125 seconds for response
headers. That deadline ends once the stream opens. The proxy controls calls
through its own endpoint. A process that knows a local server's port can still
contact it directly over loopback. A changed address needs a fresh session.
An interactive reopen replaces the endpoint and session bearer. Verify that
real providers pick them up on resume and switch. The local
proxy excludes stdio servers, servers on other hosts and the reserved name
`paseo`. The linked lead still gets its grants through the controller at home.
The scratch test gives B a different grant to detect reading the wrong config.
Both leads must see only Paseo and home's test server, list and call its tool,
then get HTTP 403 on the next request after home withdraws the grant.

Check stdio and other-host grants for local leads, remaining commands, skill
delivery and guard hooks under lead-kit. Neither scripted lead reported a
system prompt at session/new.
Measure what ultimately reaches each harness, including resume and switch. Check the session
after Paseo merges prompts, tools and MCP servers. Include OpenCode bridge settings,
Pi discovery and history on a harness switch. Compare two hosts against the intended
project and Mission context as well as each other. Verify every rotation account.
Only a dedicated scratch daemon should set `MISSION_ISOLATED_ROOT`. Keep credentials
and personal settings untouched. The live isolation decision is separate from ask-switch.
Paseo terminals and worktree setup commands still use the daemon environment.
Cover both before any live switch.

The directory checks run on each isolated lead open, including history and
resume. Set MISSION_ISOLATED_ROOT to an absolute physical directory other
than `/`, with no `:`, `..` components or linked ancestors. Missing roots
are created with mode 0700. The daemon user must own the root, its optional
bin folder and the command folder. Group and other users must have no write
access there. The isolated command uses the physical system temp folder.
The lead home must also deny all group and other access. Its Claude, Codex,
Pi, .agents and XDG directories must be real and daemon-owned when present.
A private home permits child caches created with umask 002. Unsafe state
blocks the open. Mission never takes ownership or changes existing modes.

This checks directories at open time. It assumes trusted parents of the
root and system temp folder, trusted system paths and trusted executables
in bin. A failed interactive reopen removes the command folder. A failed
history read leaves the existing command in place.

Mission checks a fixed set of Claude and Codex inputs even
when an alias or adapter launches them. Each listed file must be absent or
a regular file owned by the daemon user with a link count of one.
The list covers AGENTS.md, AGENTS.override.md and config.toml in .codex,
CLAUDE.md, CLAUDE.local.md, settings.json and settings.local.json in
.claude, and .claude.json in the private home or its .claude directory.
The skills directories under .agents, .codex and .claude, plus .claude/rules
and .claude/commands, must be real daemon-owned directories when present.
The checks use metadata before the existing Claude exclusions check reads
settings. They leave files and links untouched.

Mission walks all five directory trees at each isolated
open, including skill assets. Entries must belong to the daemon user
and be real directories or regular files with a single link. This
rejects symbolic links even within the same home and hard links even
in non-Markdown assets. Each tree has its own limit of 8192 entries
across all depths, counting files and directories together. A larger
tree fails the open. The limit applies to entry count only.

A skill with a bundled node_modules or Python virtual environment can
block a reopen because of its size or links. Keep dependencies outside
the five trees. Remove links or reduce the affected collection before
retrying. If a file disappeared during the scan, retry once it settles.
Mission leaves the original tree intact.

In an offline Codex prompt check, a synthetic skill appeared via a linked
category, a linked skill folder and a hard-linked SKILL.md in both Codex
skill locations. This happened even below a skill with its own SKILL.md.
A symbolic link to the manifest alone did not show that marker.
The local check refused all four layouts in both locations. Ordinary
nested skills still loaded. Tests also exercise nested Claude rules and
commands at the file check. They do not measure Claude discovery of links.
The check does not cover .claude/agents, output styles, prompts or
imports from otherwise valid files.

An offline Codex prompt check with synthetic inputs showed a personal marker
through both symbolic and hard links to AGENTS.md and config.toml. The local
check refused those opens. Both clean controls kept the project marker.
If a link blocks a reopen, the operator can remove the link and retry.
This does not detect copies, links hidden by inaccurate filesystem metadata,
other providers' own input files, later changes or races with another process
under the same user. No sign-in or provider credentials were used.

The local Pi follow-up requires .pi/agent/mcp.json to be absent inside
each isolated home, including aliases and custom providers. Paseo's Pi
adapter can merge this file with Mission grants before the child starts.
A copied file added an extra server just as a symbolic or hard link did.
The hook refuses even an empty file and leaves it intact. Move it out of
the private agent directory and manage the servers through Mission grants
before retrying. Ordinary chats keep their existing settings.

The offline check calls the pinned Paseo Pi client for start and resume
with a recording runtime that advertises pi-mcp-adapter. The control
must get a synthetic private server alongside the grant. After each
refusal and cleanup the prepared configuration must contain only the
grant. Only Paseo's adapter merge of this one file on create and resume
was measured. The hook and adapter were exercised separately. The check
does not establish how the daemon passes the environment between them
or whether another path can merge the file without running the hook.

The real Pi executable and its extensions were not run. Their discovery
of project files, imports and other settings is untested. If they create
mcp.json themselves, the next isolated open will be refused.
Built-in Pi MCP, sign-in and live calls remain untested.

The home inputs follow-up (12-20, from a read-only survey of the pinned adapters) refuses
more of the lead's private home, because it lasts across resumes. Any entry refuses the open:
.pi/agent/{AGENTS.md, CLAUDE.md, SYSTEM.md, APPEND_SYSTEM.md, extensions, skills, prompts},
.claude/{agents, output-styles} and .codex/{prompts, rules, hooks.json, plugins}. Paseo inlines
.codex/prompts bodies itself. .claude/plugins may hold only Claude's own store/ of private
files: the real Claude CLI writes a usage counter there on its first turn. Files a provider writes
for itself are read: .claude.json (mcpServers, also per project), Claude settings (mcpServers,
enabledPlugins, extraKnownMarketplaces, hooks, enableAllProjectMcpServers, enabledMcpjsonServers),
.pi/agent/settings.json (packages, extensions, skills, prompts) and .codex/config.toml
(mcp_servers, developer_instructions, instruction files, notify, a hooks table; plain, quoted,
dotted and inline spellings outside a whole-line comment, read line by line in one pass; a quoted key with a backslash escape is refused in one pass per line; a Windows path in a value stays fine).
A hooks key is refused under any table too (for example [features] hooks), on purpose: a fake header
inside a multi-line string could otherwise hide a root one. notify or hooks as any part of a key
(a profile, dotted, inline or in a header) is refused too. A word in a path, such as a project folder named mcp_servers, is refused.
Claude settings also refuse apiKeyHelper and statusLine, which run a program. Every link check
runs before any of these files is read. A file over 16 MiB or JSON that does not parse is refused
(a byte order mark and an empty file are fine). Not checked: Claude settings env and
autoMemoryDirectory, Codex plugin tables and Pi models.json.
Risk: the lists come from runs with no network. A networked Claude may write marketplace or cache
files into .claude/plugins, and Codex writes .codex/rules when a command is allowed for always.
Either refuses every later reopen of that lead. Recovery: remove the named entry from the lead's
private home. Check both on a networked run before any live use. An isolated Pi lead cannot install
an extension in its home: an MCP extension for Pi must come from the checkout's own .pi settings.
The checkout's own files stay project input. Pi's reading of parent AGENTS.md and CLAUDE.md,
the Pi CLI and /etc managed files are untested; the Pi binary is not on this host.

The combined hook gives an isolated linked lead the Mission skill, only the MCP grants
from home and the same clean environment for linked checks. History opens get no tools.
Local lead tools also bind ledger checks to the isolated provider environment. The
scratch regression invokes mission_open and checks the home, agent ID and Codex path.
With isolation enabled, a local lead whose checkout does not match its project raises
an error in the hook. Confirm how each real provider handles a rejected hook before
enabling the feature. The unit test covers the hook boundary only.

The human approved shipping the checks and rotation together, then starting b-mcp on 12-17.
Checks and rotation reached main at b513cc0. No live deploy.
Linked MCP and the generated newPrompt effect reached main at 0648758. The tab RPC test
includes mission.mcp at 91ee9f9. No live upgrade.
The linked plugin asks home for the registered mission's granted server names during agent.open.before.
It gives the session private loopback URLs for those names. Home checks grants on every call with
the existing /s route. Replies stream back over mission.mcp. The broker remains available for older hosts.
Discovery waits up to three seconds. Requests have a 1 MiB limit. Active streams refresh the link
timeout and check for a disconnected client every 20 seconds. Archive closes the lead's listener.
During the refresh the phone scroll assertion in chat-scroll-shift.test.tsx failed once.
Browser group 4 passed unchanged on retry. Its fixture uses a fixed header and omits Road.
Home watches the lead records it owns. The plugin offers the 13 lead tools and two reads, ledger and leg_show.
The controller checks the lead again before it runs a command. It uses the same permissions and queue as remote MCP.
On start, the host must report tool version 1. Home must confirm a subscription for the new lead ID.
Only then does start set missionLink=home and omit the mission MCP entry. Older hosts keep the broker.
The controller test uses a scripted lead on a scratch server. The remote start test uses a fake Paseo.
No live activation or upgrade in this round.

b-shim reached main at 05c423b. It adds mission to PATH for a linked lead and new terminals in its workspace.
Each lead has a private folder and local socket. Archiving a lead removes both.
A terminal without a lead ID can read. Writes require the matching lead ID and stay off during checks.
The scratch test confirmed both shells read home. The lead wrote only at home.
Create the test lead with `w.agents.create` on the open workspace. Two workspaces can share a folder.

The human transferred account rotation to b-shared on 2026-12-17. The old mission is retired.
Read `docs/missions/account-auto-rotation.md` for the account rules. Token accounts need no usage feed.
Host start uses the target host's account list and warns when it must use the configured lead.
When all accounts are out, the controller publishes the next reset for the road and the app.
The existing controller saw a real limit at 05:17 UTC and resumed this lead after the 05:50 reset.
That proves the earlier controller path. The new code has had no live rollout.

b-checks routes linked open and close calls through mission.check. The plugin keeps the command
in memory by lead and stream. Home sends a digest to match it. A missing check gives no result.
The older terminal path still handles checks outside a linked call, including manual verification.

## Next steps
1. Coordinate any app deploy with mission/app. Keep the old launcher until the switch.
2. b-skill reached main at eae3b32. hostStart sends the checkout-specific rules in the provider session.
   The plugin appends the Mission skill and includes it in the mission_rules description for ACP.
   Setup still writes the same skill file. The branch includes the orchestration rules, stamp and
   goldens from 103786b on main. Compiled remote rules include the new guidance and the assigned checkout.
   The human approved the remote-only rules correction on 12-17. hostStart records the resolved
   checkout before opening the lead. cmdRules uses it only for that authenticated lead's own mission.
   An older registration can use the last host step when its name or server ID matches. With no
   matching assignment, rules retains its existing behavior. No ledger format change.
   The scratch ACP probe compares the rules from the shell and the tool on the remote worktree.
3. The initial b-views adapter and scratch isolation hook reached main at 0850507.
   The pinned GenUI web block needs a file callback for Mission's routes.
   Resolve the path in the chat's checkout and open its file panel. A mission page can open
   before anyone has visited the host's workspace list. Use the linked lead's own directory.
   Prefer the matching host's row when resolving a link. A routed agent can still be
   known only to the chat list, so keep that fallback (app/tests/links.test.ts).
   Only the GenUI chat spec gets the file callback. The relay resolves the current agent
   host for load_data, load_image, project_changes and project_patches at each request.
   A lost read fails there. The real browser proof caught a gap in the simulated
   link test. Clicking File's nested Pressable stops the click before its outer
   link sees it. The shipped fix activates the link from the GenUI chat capture
   handler. Keep both activation paths in the browser test. The full file route
   loads the host workspace itself, even when first entering from a mission page.
4. Isolation follows the file views. Prove the real provider launch and lead kit, marker
   removal, rotation accounts and two-host behavior before asking for a live switch.
   lead-kit hooks (12-21): a Claude lead in a private home lost the mission-hook guard, which lives only in
   personal settings. Mission now writes `.claude/mission-guard.cjs` (the guard of server/core/guard.ts, made
   to run alone) and its PreToolUse hook into the private settings, run by the plugin's runtime.
   `--claude-turn` proves on home and B, with the real CLI: the checkout's hook and allow rule run, the guard refuses a hand-made lead, mode is auto, and no personal hook or
   rule runs.
   iso-compact (12-21): Mission also writes `.claude/mission-compact.cjs` (the text of sessionStartHook in
   server/core/hooks.ts, made to run alone) and a SessionStart hook with matcher compact. It runs
   `mission ledger|road|rules $MISSION_KEY` through the lead's own `mission` shell, so an isolated lead gets
   the same text as an ordinary lead. These two hooks are the only hooks the private settings may hold; the
   guard alone (the last version) still opens and gets the second hook. `--claude-turn` runs `/compact` on
   home and B and checks that the next turn has the road, ledger and rules; with the hook off, it fails.
   For reporters, the hook also reads `mission board <project>` through the private shell.
   Only the bound project is allowed, with no flags. Home checks the linked reporter again.
   test/lead-guard.test.ts checks a board row through both shells and the installed compact script.
   The script finds mission on PATH, and the lead can change its own settings, script or shell after the
   open check (same user), so it can feed itself other text: the open-time limit noted above. The text says
   `mission ledger <key> --verify`, which that shell refuses; it stays byte-equal to the ordinary hook.
   Codex 0.179 runs a hook only once its hash is trusted in user config (`hooks.state`), and project hooks only in a trusted project, so no Codex lead runs hooks, ordinary
   or isolated. `--codex-turn` proves mode auto and sandbox workspace-write for a lead (not its approvals); its hook counts
   prove nothing until a hook is hash-trusted.
   codex-sandbox (12-21): why Codex ran read-only in mode auto under `--native-switch`. Paseo 0.22.1 sends Codex a
   sandbox only when the agent has an explicit modeId or a providerOptions.sandbox_mode
   (codex-app-server-agent.js: hasWorkflowModeOverride); with neither it still reports mode auto, and Codex picks the sandbox itself: workspace-write in a trusted
   project, read-only elsewhere. The control: the scratch trusted `ws/<host>`, but the Claude layout's
   checkout is `ws/[team] <host>/group/checkout`; fixed, the control now gets workspace-write and the run
   asserts it.
   rotation-mode (12-21, the lead's yes; no live lead on account-auto-rotation, accounts.ts free): a move to
   a fallback now requires a compatible mode. The native switch probe uses Mission's rotation. Claude Auto goes to Codex
   Auto review only when Paseo lists it. Otherwise the lead stays and the probe reports the missing
   switch. Check workspace-write and Auto review again on reload. Return to Claude with Auto.
   The owned start test in test/session.test.ts passes Mission's start request to the scratch plugin
   with a private root. The ordinary daemon still filters the caller's isolation setting.
   Guard gap, live until main is installed: `paseo --host h run ... role=lead` passes there. 4bc9101 closes it
   in the repo; only a backslash line break between paseo and run still passes (the human's A, 12-21).
   Pi is not installed here: Pi is untested.
5. b-cut covers lost links, plugin restarts and stored results. The plugin call limit is 120 seconds.
   A lost reply gives an unknown result. Check the ledger before retrying.
6. b-cut.log (the human, 12-20): home logs each granted MCP tool call to `<ledgerDir>/.mcp-calls.jsonl`,
   mode 0600, one JSON line: at, mission, lead (agent id), host, server, tool. No arguments or answers.
   Two paths write it. server/mcp-route.ts logs every call that passes home's route, with the lead's
   server id as host. server/plugin-mcp.ts logs a home-checkout lead's direct call, with host "home".
   The dot name keeps it out of every ledger reader. A body over 1 MiB on home's route gets one row with
   tool "(body over 1 MiB)"; the call still goes through. Tool names are cut at 200 characters, and the rows
   of one request go in one append. No rotation yet. A write error is said (the route's say, the plugin's
   stderr) and never stops the call. A row is written once home has read the whole body, before the
   answer: a failed call has a row, a call home could not dial has none.
   The isolation and tools scratch modes check for the row: a lead on B lands in home's log with
   B's server id. A Mission installation that serves its own home checkout logs to its own ledger dir.

## Approvals
Use the transfer section above for the remaining decisions. No approval
to publish code authorizes a change to live daemons.

## Traps
- The GenUI web callback assumes a Paseo workspace URL. Recheck File and Snippet clicks
  when refreshing the bundle. The app gives only the GenUI chat block a different callback.
- Do not `find /`: it ran 10 min. The Paseo packages are under the global `@getpaseo/cli` node_modules.
- Run `bun install` in a fresh worktree. Run one Bun suite at a time. Tests share a folder lock in test/world.ts.
- Scratch runs can exceed the 90-second check limit. Allow time for installs with
  `MISSION_CHECK_TIMEOUT_RUN=600 mission close ...`. Keep the shared config unchanged.

## How
- Set `MISSION_DAEMON_SERVER` to the trusted install directory containing
  `node_modules/@getpaseo/server`, then run `bun scripts/ops-pi.ts` in a
  scratch environment. It checks the pinned server version and uses
  disposable files. It needs neither a running daemon nor a Pi account.
  Run it separately from the unit tests and repeat after each server
  version change. It relies on the pinned adapter's internal interface.
- Run `bun test test/isolation-inputs.test.ts test/isolated.test.ts test/claude-parents.test.ts`
  for linked instructions, nested trees, the entry limit, recovery and preservation of the Claude exclusions.
- Run `bun test test/isolation-paths.test.ts test/plugin-shim.test.ts test/isolated.test.ts`
  for directory checks, linked temp folders and local and linked reopen recovery.
- Native Claude and Codex launch checks require Linux `/usr/bin/sha256sum`.
  The harness resolves the scratch root before launching either CLI.
- With the CLI built, run `bun scripts/ops-matrix.ts isolation --claude-turn`
  and separately `bun scripts/ops-matrix.ts isolation --claude-alias`
  in the private loopback namespace described below. Each needs the native
  Linux Claude Code executable on PATH, readable `/proc` and a clean
  `/var/tmp` ancestry. Claude can load settings above a checkout. The test
  creates private workspaces there and refuses ancestor Claude settings.
  The fixture uses dummy authentication and compares requests in memory.
  A setup error before daemon startup can leave a private scratch directory
  under `/var/tmp`. Confirm ownership and inactivity before removing it.
- For native Codex turns on Linux, build the CLI, warm the scratch plugin's npm
  cache with the ordinary isolation check and use
  `unshare --user --map-current-user --net --keep-caps sh -ec 'ip link set lo up && exec bun scripts/ops-matrix.ts isolation --codex-turn'`.
  Replace `--codex-turn` with `--codex-tools` for road access, a pending ping,
  grant withdrawal and recovery.
  Run separately with `--codex-stream` for withdrawal during an acknowledged
  server-sent event stream. Both tool modes need the private loopback network.
  Use `--codex-switch` in that namespace for the ACP to Codex round trip.
  For the native round trip, run `bun scripts/ops-matrix.ts isolation --native-switch`
  separately in the same namespace with both CLIs and the Claude prerequisites above.
  Keep the per-run XDG cache, temporary files and shared npm cache on disk.
  The ledger note on lead-kit gives the local launcher command.
  Use a fresh scratch cache and the same npm cache for both runs. Each mode
  requires a loopback-only network, readable Linux `/proc` and a Codex launcher
  that preserves its PID into the native executable. The npm launcher used
  Node 26 with `execve` here. The scratch model uses no credentials.
  It compares the request in memory and records the result without the prompt.
- After building the CLI, run `bun run smoke:ops -- isolation --codex-prompt`
  with a Codex CLI that supports `debug prompt-input`. This adds a Node symlink
  to each scratch host's isolated bin directory for the npm launcher. It keeps
  matching marker names in evidence and discards the rendered prompt. No login
  or model call is needed. A missing CLI or failed render fails this mode.
- After building the CLI, run `bun run smoke:ops -- isolation` for the ordinary
  controls and isolated start, reload and provider switch on home and B.
  Use a separate invocation for views.
  A trace of the browser run showed Codex app-server creating `.codex` under
  the shared scratch HOME. Browser runs now set a separate CODEX_HOME per host
  for discovery. Views requires an empty shared HOME. Isolation permits only
  Mission's turn times and road prints for that run's leads. Any other entry fails.
  In a fresh scratch home a late install reply is accepted only after confirming
  the plugin is enabled and running. The install-only test still requires a reply.
  These checks use no account credentials and prove no real account behavior.
- When the shell mask is 077, use `(umask 022 && bun test --timeout 60000)`.
  The installer tests create fixtures with modes 0640 and 0755 and check that
  those modes survive setup.
- If the mobile Queue assertion times out under load, run the entire app gate
  with `VITEST_MAX_WORKERS=1 bunx tinker check --write` from app. This keeps all
  eight browser groups and the original timeouts.
- Run `bun run smoke:plugin` (about 4 minutes; root build, then `bun run build:client` and `bun run build:server` in app;
  `MISSION_DAEMON_SERVER` as below) to check the plugin of origin/main on one scratch Paseo: git install, restart, the
  panel in Paseo's own web app at 1440 and 390 px, lead tools, hooks, and Mission's app beside it. The chats are a
  scripted ACP provider. Faults are printed and do not fail the run; `--strict` makes them fail it. `OPS_PLUGIN_REF` picks
  another commit, `OPS_PLUGIN_OUT` the folder for the log, `result.json` and the pictures (they show the host's name).
  Each judging row also gets a broken version that must fail. Both ports are loopback and want a secret of the run: a
  cookie at the door before Paseo's web app, the sign-in of Mission's app. Limits: the door asks at the first request of
  a connection only, and holds off neither root nor the same user. The browser may reach these two ports only, because
  Paseo's web app tries `localhost:6767` by itself, which can be a live Paseo.
- After `bun run build`, run `bun run smoke:ops -- peers` for two integrated daemons
  and a standalone Paseo with the same plugin in fresh scratch homes. Home must
  subscribe to B for a temporary lead ID without a broker. The standalone must
  pass the old subscription probe and fail the managed CLI preflight. Run
  `bun run smoke:ops -- ready` separately for doctor, the tab and a disabled plugin.
- Build the CLI with `bun run build` and the production app with `(cd app && bun run build)`.
  Run `bun run smoke:ops -- views` with Playwright Chromium installed for the app.
  In a private network namespace Chromium reports offline with loopback alone.
  For views only, a local launcher outside the repo adds a dummy interface
  without an external route so the app opens its local WebSocket. Keep native
  checks on loopback alone.
  It uses the local GenUI 0.3.3 package or `OPS_GENUI_DIR` pointing to an unpacked
  copy. Set `OPS_VIEWS_OUT` to keep the six screenshots in a chosen directory.
  The default is the matrix's evidence/views directory. When overriding XDG_CACHE_HOME,
  keep PLAYWRIGHT_BROWSERS_PATH pointed at the installed browsers. Allow up to 600
  seconds for a ledger check. Run after the app suite, which rebuilds the client.
  The agent is a scripted ACP provider. Both Mission daemons run on the same
  machine, with separate workspaces, homes and ledgers. The browser probe gives
  each run fresh daemon records. Reusing a workspace restored an older local lead
  with matching labels and the linked marker check caught it. Include stale
  local lead records in the move proof. Keyboard activation is still untested.
- Run `bun test --timeout 60000 test/isolated.test.ts test/plugin.test.ts test/plugin-mcp.test.ts test/skill.test.ts`
  for the combined scratch hook and ordinary launch checks.
- In app, run `node node_modules/.bin/vp test run --project browser tests/browser/genui-files.test.tsx`.
  Run `bun --bun vp test run --project server tests/links.test.ts tests/genui-route.test.ts tests/relay.test.ts`
  for changes of host, offline reads and the existing Send behavior.
- Run `bun run build`, then `bun run smoke:ops -- research`. Add `--paseo-cli` for the installed CLI.
- Run `bun run smoke:ops -- link` for rows 2 and 4 with a remote lead. Use separate runs for each mode.
- Run `bun run build` then `bun run smoke:ops -- ready` to compare the tab and doctor on three scratch servers.
- Run `bun test --timeout 360000 test/plugin-mcp.test.ts test/linked-mcp.test.ts test/linked-tools.test.ts test/mcp-list.test.ts test/plugin.test.ts test/tab.test.ts test/skill.test.ts`.
  Tab asserts the complete RPC list. The tab and Tinker tests share the golden fixture lock.
- Run `bun test --timeout 60000 test/lead-mcp-e2e.test.ts test/tinker/remote-start.test.ts`
  for remote checkout selection, local output isolation and CLI/MCP agreement.
- Run `bun run smoke:ops -- tools` after a build to check controller links, granted MCP calls and revocation,
  shell and terminal access, host checks and retirement. Register the lead ID before opening the session.
- Run `bun scripts/stamp.ts` and `bunx tinker check --write` at the root.
  In app run `bun scripts/embed-client.ts` then `bunx tinker check --write`. Review the generated changes.
- Before an approved push run `git fetch`, `git rebase origin/main` and `mission who`.
  Run `bun run build` and `bun test --timeout 60000` at the root, then
  `bun run build` in app. After checks run `git push origin HEAD:main` at the root.
  Keep isolation-wip separate until its review and approval.

## Start here, before 2026-12-31
The handover at the top replaces this list.
1. Read this file and the mission page.
2. Read `mission ledger mission/app` and match transferred work to its new legs.
3. Run `git log --oneline -10` and `git status --short`.
4. Run `mission road mission/app`. The previous road and notes remain under mission/plugin-paseo.
