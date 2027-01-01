# Mission: mediator-2

### Current, 2027-01-01 02:40 UTC. It replaces the staffing, model and order notes below

The road and the notes on its legs hold the state: `mission road mission/mediator-2 --all`. The long page up to this day is kept whole outside the repo, in the evidence folder (handoff-mediator-2-full-20270101.md).

**Words of the human in force**
- Roles, 12-31 00:45: the manager owns progress toward the goal, leads handle scattered context, a doer does one job.
- Models, 01-01 02:23: "Use this setup for now - lead opus - pm astra - doers sonnet - reviewer astra". 01-01 02:30: for all projects. Live in the settings since 02:31, for new agents.
- Goal loop, 12-31 13:53: no stop hook; time and two-way messages; doers report; the lead is woken by itself. 15 minutes for leads, 30 for the manager. Quiet messages are fine.
- 01-01 00:06 (Q157 A): the new role words ship and install with the goal loop, and running agents get the new text.
- 01-01 02:20 (Q158 A): the guard line in the Claude settings, and a fresh chat for the manager of create once its handoff is up to date.
- Pull, ping and the wake for an away worker: not decided. Nothing of it is built.

**Order of work**
1. goal-loop-build: last commit, a short review by a new Astra reviewer, then goal-loop-ship (main, install, role texts). No change under app/ on main before Release 53 of mission/app is live; that part is goal-loop-app.
2. fresh-chats: the human retires the old chat, the new one is opened at once.
3. codex-vibea, return-keeps-ready, login-model-pair, login-hooks (needs the human), paseo-report (the human reads the text first), role-text-compact, reset-undo.

**Traps**
- Never read an agent with Paseo's get_agent_activity, and reload no session over 20 MB: Paseo stands still for everybody.
- A doer on the first place works in the lead's own folder, and its checks need that folder clean.
- Return a leg with a text of its own, or its doer can not take it again.

### Resume 2026-12-29 07:19 UTC

This update supersedes earlier staffing and batch instructions. The human approved this exact replacement at 07:01 UTC through the reporter on claim-text. Running-lead refresh is separate.

> Work and test only in the worktrees of this mission: <worktree> on <branch>, and each further doer in its own. Files there need no claim.

The primary checkout is on m-mediator-2. Its previous tip is preserved as m-mediator-2-preserved-1229. Batch-51 at 6228184b passed Tinker but failed two binary tests and the agreed lead text test. See dist/mediator-2/batch/final-6228184b. Require green checks and Fable review, then notify the reporter before a push. Release 51 is out.

Sign-in is complete. One trial builder began 12-29 07:19:28 UTC. End the trial by 12-30 07:19:28 UTC. Keep it out of rotation. See login-layer-live and dist/mediator-2/layer/install-smith.md. Both initial usage records match this mission and role.

Honor newer human instructions carried by the project manager, including rule changes. A reporter's own suggestions are separate. See relay-rule for the 07:07 human request. The 07:05 approvals cover only an idle reload of the named throughput lead and the staged vibea move, with no removal. See dist/mediator-2/handoff-next.md and the current leg notes.

### For a new lead, 2026-12-29, about 05:45 UTC

This replaces the staffing notes of 12-28. Start with `mission road mission/mediator-2`, then the notes of the legs that are now. Both earlier doers and the reviewer ended with the retire: start your own (one first).

**First, in this order**
1. **Login layer, legs ask-sign-in and login-layer-live.** Yes of 12-29 03:16 (leg ask-login-proxy): Mission's layer with CLIProxyAPI v8.1.40 on smith, then one builder of this mission for a day on one Codex login that the human signs in. Not covered: a Claude login, more agents, another host. **Installed since 05:10 UTC** (3028999f, Fable passed it), no login in it. The pin "sign-in" asks the human; when they answer, run `control sign-in solo` in your own session and never cut it, and show link and code in your own chat only: never in a note, a pin, the ledger or a message to an agent. Then dist/mediator-2/layer/install-smith.md from "activate" on. Keep layer-trial out of the rotation.
2. **Role settings per mission, leg role-words**, yes of 12-29 03:33. Branch role-words, 1df37eae, passed by Fable; four low findings to mend (dist/mediator-2/astra/fable-role-words.md), above all: a lock file that cannot be made reads as "somebody else is saving" for ever, and with no rotation the login layer's entry counts as a fallback. The page is mission/app's. The new lines of a start (dist/mediator-2/designs/role-start-words.md) need the human's yes; bring them with the install question of the batch.
3. **create's package, leg send-package.** The lead sends. Commands, conditions and the 5 MB trial are in the notes of the leg; the reporter's word comes first.
4. **vibea and vibea2, pin "vibea-move", leg ask-vibea-move.** The human decides whether create's four missions move to a Paseo of Mission's own there. The way, the way back and what is not settled: dist/order-156/REPORT.md in the worktree ending in -d2. Nothing is moved or removed before the yes; vibea2's old Paseo needs a look from the host itself.
5. **Freezes, leg freeze-watch.** Two user units of order 148 sample to 07:50 UTC into dist/order-148/monitor.md in -d2. Then: did freezes over 15 s stay away since /tmp was cleaned (12-29 04:10)? The human's plan of 04:08 (leg smith-disk) has the goal: 24 hours with none. The limit for heavy runs (leg heavy-limit, dist/mediator-2/astra/next-heavy-limit.md) waits for that answer. Avoid reloads and account changes of long chats, whole reads of paseo.db and large files in /tmp or /dev/shm: they are memory.

**What stands**
- **Live: 168a4f2c** on smith, vibea and vibea2 since 12-29 04:34 UTC. Way back and digests: notes on leg live-168a, kit in dist/order-149/install of -d2. Keep src-94d3c4e8 and cli-b10cae2a.
- **Next batch: branch join-168, 69da3155** on 168a4f2c. Fable passed all of it (last verdict 12-29 05:24 on leg after-batch). Next: role-words on top (only server/stamp.ts conflicts: bun scripts/stamp.ts), the four lows, the full check and the suite, then main, then one install question with the new output words (dist/mediator-2/batch/final-69548442/output.md and designs/role-start-words.md).
- **No push to main until the reporter says release 51 is out, and no heavy run until the reporter says its full check (since 05:25 UTC) is over.** One heavy run at a time on smith (~/.local/share/mission/heavy.lock); app's check goes first.
- **Roles (the human, 12-29 02:46 to 03:28).** Leads and builders Codex Astra (gpt-6.3-astra) high, reviewers Fable 5.2 high on claude-dao-anh-duc-dh, DeepSeek builds for mission/app only. Way back of the config: config.json.bak-swap-20261229T0304. The dao profile has an empty shared token in the settings of Mission's Paseo (copy config.json.bak-dao-20261229T0331). Its 5 hours are shared with create's leads on vibea.
- **All other Claude names on Mission's Paseo are one login** (96 % of its week at 05:07, reset 12-30 14:00 UTC); the controller has no reading of it. Leg role-swap.
- **Swap order:** this mission first, then app after release 51, the Project chat last.
- The last commit of role-words after 1df37eae is this page only.
- State of the first builder: dist/mediator-2/state-346.md. Orders and reviews: dist/mediator-2/astra/ (next-1229-*.md, fable-*.out.md). dist is not in git, so both worktrees must stay: each has a file KEEP.md that is not committed.
- **"done" before main:** the live command takes a leg as done only when its commit is on origin/main (shared/review.ts:203, found by Fable). So login-layer, role-words and login-proxy-try stay now until they land. The refusal says "needs a checked ready for check", which misleads: say in the batch that the commit must land first.
- **Never begin a note with "decided: mission changed"** unless the goal did change: the live command sends all done legs back.

For each review, give the registered reviewer
[the mediator brief](../../docs/research/mediator-2/reviewer.md) and append the
leg, base and candidate SHAs, criteria, proof paths and previous findings.
For move-account use the app contract and reconcile all 24 first-round
findings, including the unresolved login proof when rotation is disabled.

Lead: a new one on Codex Astra since 12-29 (write your id here; before it paseo-070be60, 12-28 16:05 to 12-29). Accepted: 2026-12-21 08:55, the human: "Yes to all three: prompt-next.md and worker.md as agreed, --leg on claim/free/who, and the Stop hook loop now."

### Resume on 2026-12-24

Live now: `fbb524e1` on smith since 22:01 UTC on 12-27 (known-room and tools-after-move together), and `80a0f59a` on vibea and vibea2 since 06:12 and 06:17; both on the human's yes, no hooks. The human said yes to the new line of `mission road` too. The next kit starts from `fbb524e1`. Check: `sh dist/mediator-2/tools-after/install/check-up.sh fbb524e1`. The way back on smith to `3ea7d10c` (live from 09:04 UTC on 12-27): `sh dist/mediator-2/tools-after/install/goback.sh fbb524e1`; then to `80a0f59a`: `sh dist/mediator-2/model-map/install/goback.sh 3ea7d10c`; after that, on all three machines to `5b1436f5` (live from 12-27 00:20): `sh dist/mediator-2/join-3/install/goback.sh 80a0f59a`. Still true: the Mission app has its own pin of the command, which mission/app owns, and a session that was open at an install keeps its older mission tool until it restarts.

Before that: `3cf5327c` (the first doer that the controller starts, the memory of moves and limits, the command as machine code), command and controller at home, since 00:12 UTC on 12-25 on the human's yes. Check: `sh dist/mediator-2/check-up.sh 3cf5327c`. To undo that install: `sh dist/mediator-2/goback-7.sh 3cf5327c`, which puts `ec108f7b` back. (`goback-7.sh` takes the version to undo, never the one to go to.) Before it `0d9a8de6` was live from 10:40 UTC on 12-24, and `f7ef8229` from 07:41 UTC. The Mission app has its own pin of the command, which mission/app owns. A session that was open at an install keeps its older mission tool until it restarts.

Installed since, all of it is in `5b1436f5` (kept as the record): branch `next` (12-25), one version of three parts.
- main `a5080cd2`: what mission/app shipped up to app release 16 (the ledger lock in open, log, close and retire; claims refused for a mission with no live lead; the road's recheck), the first doer that the controller starts, Mission's daemon on a linked host, Tinker 0.58.1.
- `strategy-ready` `50189367`: a refused login puts its account out, moves that stop a running turn have an end, and the limit of one model is no limit of the account; on `next` itself that limit is kept by account and model.
- `crew` `ea8656f3` (slice crew-far): up to five doers on a linked host, a place for each doer, one start and stop code. Not in it: strays shown and adopted (crew-see), the reviewer's place, the refusal of an agent's own starts.
Install it with `sh dist/mediator-2/golive-next.sh <sha> --check` (looks only), then the same without `--check`: from `3cf5327c` only, with the records that `goback-7.sh` reads, and it goes back by itself when its check fails.
Each install, and each way back: compare the account names in the daemon home's config.json before and after (names only, never a value): `jq -r '.agents.providers | keys[]' config.json`. A way back to a version from before keep-plugins (12-25): with Mission's daemon stopped, copy the folder `plugin-settings` of the daemon home to a place outside it first, and put it back when the newer version is there again. The start of an older version writes the live Paseo's settings over it, and with none there it removes the folder. The `mission daemon start` of `087b5c89` and older drops the accounts that were added in the running daemon.
Way back from it to `3cf5327c`. 1. With the new command still live, `mission doer stop <key> --id <id>` for each of doers 2 to 5 on a linked host: `3cf5327c` knows one doer there, refuses to start a second, and would leave the others with nobody to stop them. 2. `sh dist/mediator-2/goback-7.sh <the sha that was installed>`: the script takes the version to undo and puts back the one before it. (`goback-7.sh 3cf5327c` would go one further, to `ec108f7b`.) 3. `sh dist/mediator-2/check-up.sh 3cf5327c`.
What `3cf5327c` does with the new files. `.<slug>.crew`: nothing, it neither reads nor removes it; its own starts and stops are not in it, and the new command sets that right when it is back ("Places of the doers"). `.account-memory.json`: it reads the file (the moves, the go-ons, the limits of whole accounts) and passes over the fields it does not know: `models`, `refused`, `worked` and `went`. At its first change it writes the file without them, so the limits of one model, the refused logins and the count of go-ons are forgotten; when the new command is back, it finds a refusal again from an error under a day old, and a limit from an agent that still shows it. The limits of one model in the file take no account out there, for anybody. Tried with both versions on one file: `sh dist/mediator-2/next/old-reads-memory.sh` (in the worktree, not in git). It reads each limit in an agent's error as one of the whole account, so a new "You've hit your Opus limit" takes the account out for everybody again, and the new command, when it is back, keeps such an entry until its reset. A move under way with `rotationStrategy.running: "interrupt"` is finished by `3cf5327c` too: it has the same file. An account whose login is refused is not out for it, and nobody is moved off it. A first doer that is asked for and not there yet: `3cf5327c` goes on with the request (the same file and form). Its birth tag names no place, so the new command, when it is back, takes that doer in at the next `doer start` or `doer stop` of its mission.
At the first look after the install (by the review's run on made-up daemons): a lead that stands on a refused login under a day old is moved to another account with a prompt, and the leads that run on that account are queued to move after their turn; if an answer came there since, that lead gets one message to go on. `3cf5327c` did nothing in either case.

The first doer work (`doer-reconcile`) is on main and not installed. That yes does not cover it: its install is a new question for the human.

At 07:02 UTC on 12-24 the human approved only `cc7a230f` through the reporter. The CLI and controller have run that revision since 07:03 UTC after one restart. Three brokers and two remote reads passed verification. At 07:08 UTC the app pins also matched `cc7a230f`. The app team owns those pins. Check with `sh dist/mediator-2/check-home.sh`. Roll back to `b3eeb692` with `sh dist/mediator-2/goback-7.sh cc7a230f`. The human deferred the Docker trial and Create contact.

On 12-24 the human removed solo work. Old Mode: lines are historical only. Leads plan, communicate, review and accept. Only registered Mission doers build, validate, fix and ship. If a doer is missing or dispatch fails, record the blocker and ask for access. Never take over or use session subagents. These rules are not installed.

Question rules shipped in `52d52b07` and are not installed. Each mission numbers legs by their first ask in ledger order, including closed asks. Read `mission card <project>/<slug> <leg>` for the number and full key. Recheck the current question before presenting it or acting on a reply. Show each topic once with brief context, proof, impact, tradeoff, recommendation and what waits. Give each GenUI question separate, initially empty custom input and topic-labeled buttons. Use the full key for offered choices and free text, including in plain text. Never infer consent from a default, blank, ambiguous or stale reply. Doers tell their lead about blockers. Existing cards remain readable.

Home launch recovery. Both cores hold the mission lock for `new` and `start`. Before dispatch they sync `<ledgerDir>/<project>/.<slug>.home-launch` with the key, workspace, generation and unique `launch` label. A retry, including a different command or host, must reconcile that attempt first. The daemon keeps each creation by that label (Paseo's idempotency key; an older daemon starts the lead without one). A refusal before the creation frees the guard, and so does the daemon's own final word on it: no agent was made, or the lead it made is archived. A timeout, lost reply, missing listing or old file never does.

If a launch stays unconfirmed, check `mission status <key>`. A new `start`, `new` or `retire` first asks the daemon's list and its creation record, and goes on when they settle it. Else each is refused, a retry too. Then the human has one command: `mission lead release <key> --accept-late-risk`. It names the risk ("The original lead could still appear. Releasing may make a second lead if you start again."), is refused before 90 s, while the daemon still makes the lead, and while its creation record cannot be read (an older Paseo, or a running plugin with no such call, surely has none, so there it goes on), writes a `decided:` line and starts nothing. `mission retire <key> --accept-late-risk` does the same and retires. A lead of that launch that only Paseo's background agents list counts as there: the refusal names it. No file is moved by hand. The separate Project chat opener retains its own retry behavior.

A lead on another host. Both cores refuse `start`, `new` and `adopt` while the mission has a lead token, one a migrate holds, or a parked lead (`shared/far-lead.ts`); the server core reads the tokens file itself, and its `retire`, which reaches no host, refuses too. The ledger's last host note says where doers start. A lead that starts or is adopted here while that note names another host writes `host: here`. For a mission that has this from before, `mission start <key> --host here` finds the lead, starts none and puts the note right. A ledger with no note of another host gets no new line.

CLI output added by launch-guards (the lead, 12-24: "the human needs one command to release it, with the risk named, like doer release"): the command `mission lead release`, the flag `--accept-late-risk` of `mission retire`, and the words of the refusals above. The other output is as before.

CLI output changed by one-lead (the human, 12-17: "one lead per mission, no matter what"). It waits for the human's yes, with its install. Q47 reuses the flag and records a new ledger step. In the table `<lead>` stands for `the lead on host <name> (<id>)`, and `<kept>` for `Its token is taken back, so it reaches no ledger here. Mission keeps it: run mission retire <key> again`; all other words are as printed.

| `mission retire`, when | Before | Now |
|---|---|---|
| Without the flag, the route did not open and no connected daemon identified itself as that host | The refusal below kept the lead | Exit 1 as before. The refusal adds `If the machine is gone for good: mission retire <key> --accept-late-risk. The old lead and its doers may still work there when the machine comes back.` No hint if the host answered, even if it failed to list its agents. |
| With or without the flag, the route failed but a connected daemon identifies itself as that host | Without the flag, an idle mirror could be archived and the claims freed while the lead ran | Exit 1 before any retirement changes. `mission: a connected daemon identifies itself as host <name>. Nothing was retired.` No hint. |
| The flag is given and the host is confirmed offline | The lead stayed parked | Before the retired line, `--accept-late-risk: leaving the lead <id> and its crew on host <name>. The old lead and its doers may still work there when the machine comes back.` |
| The flag is given and the route did not open, but the evidence is incomplete | The lead stayed parked | Exit 1. The refusal adds `Could not confirm an enabled, configured host was offline on this try. Exactly one config entry must match exactly one host in the fresh list by server id or unique label.` |
| The flag is given and the host opens but never lists its agents | The refusal said the host did not answer | Exit 1. `mission: <lead> was not archived: that host answered but did not list its agents. <kept> when it can list them (start refuses until then). A release is unsafe.` For a previously archived lead the opening is `<lead> was archived, but`. When its list fails after archive in this run, the existing refusal below adds `A release is unsafe.` |
| A left-behind agent later calls a command with its own record | Its birth record could authorize a write | Exit 1 in both command cores. `mission: this agent was left behind by mission retire and cannot act here.` |
| Another command holds the lock of the mission | Retire took no lock, and said nothing. With a doer, a reviewer or a launch open: `mission: another start of <key> runs now. Wait a minute, then: mission status <key>` | First, on stderr: `mission: another command starts, moves, messages or retires <key> now: retire waits for it, 5 s at most`. Still held after 5 s, exit 1: `mission: <key> is still being started, moved, messaged or retired by another command. Nothing was retired. Run it again in a minute: mission retire <key>` |
| The host does not list the lead, or its list fails after the link opened | `<lead> was not there to archive (archived or gone already); its token is taken back`, exit 0 | The same line and exit 0 only when the host's own list lacks the lead. A list that fails: `mission: <lead> was not archived: that host did not answer. <kept> when <name> is back, and it archives it there (start refuses until then).`, exit 1. That line is the old one of a host whose link did not open |
| The lead is archived there, but the host's list then fails, so its doers and reviewers are not seen | `retired <key>: …`, exit 0. A doer there went on, and no later retire looked at that host | `mission: <lead> was archived, but that host did not list its agents after that, so a doer or a reviewer of the mission may still run there. <kept> when <name> is back (start refuses until then).`, exit 1. The next retire archives them |
| A doer on that host cannot be archived | `mission: could not archive doer <id>`, exit 1. The next retire did not look at that host | `mission: could not archive doer <id> on host <name>. Archive it there, then retire again: mission retire <key> (start refuses until then)`, exit 1. The lead is archived and stays kept, so the next retire archives the doer, or ends when it is archived there by hand. A doer on this machine: the old line |
| The lead was archived by a retire before (one of the two rows above), and the host does not answer now | That retire had let the lead go, so nothing was looked for there | `mission: <lead> was archived, but that host did not answer, so a doer or a reviewer of the mission may still run there. <kept> when <name> is back (start refuses until then).`, exit 1 |
| The host lists the lead, but not by its labels, or only at the second look | `<lead> was not there to archive (archived or gone already); its token is taken back`, exit 0. The lead went on | It is archived by its id: the row `AGENT ID  STATUS  ARCHIVED AT`, exit 0 |
| The same, and the lead is running | as above | `mission: <lead> was not archived: it is running there. <kept> when its turn has ended (start refuses until then).`, exit 1 |
| The same, and its labels name another mission | as above | `mission: <lead> was not archived: its labels name <other key>. <kept> when you have archived it there by hand, or put its labels right (start refuses until then).`, exit 1 |
| The same, and the archive there fails | as above | `mission: <lead> was not archived: that host could not archive it (<reason>). <kept> to try it again (start refuses until then).`, exit 1 |
| A start there lost its answer less than 90 s ago, and the host does not list the lead yet | `<lead> was not there to archive (archived or gone already); its token is taken back`, exit 0 | `mission: <lead> was not archived: its start there lost its answer <n> s ago, so that host may still make it. <kept> in a minute or two (start refuses until then).`, exit 1. After 90 s: the old line, exit 0 |
| A move (`migrate`) that stopped half way holds the lead's token | The token went. No line named the lead | The lead is archived with the same row, or kept with one of the lines above |
| The mission's workspace is one on a host that has the mission's tag of this machine too | The row `WORKSPACE ID  STATUS  ARCHIVED AT`: it was archived there, and its worktree went | No row. It stays, with its worktree |
| Another command of the mission runs while a retire holds the lock | It ran beside the retire | `start`, `new`, `adopt`, `migrate`, `worktree`, `lead release` and the `doer` commands wait 5 s, then: `mission: another start of <key> runs now. Wait a minute, then: mission status <key>`, exit 1. `send` waits 20 s, then: `mission: <key> is being started or moved now: nothing was sent. Send it again in a minute`, exit 1. Both are known lines: they say start or move, also when it is a retire |

`mission start`, `new` and `adopt` refuse with the known `<key> has a lead on host <name> that a retire could not archive: …` in more cases: each time a retire above ends with exit 1 and did not archive the lead. When it did, they have two new lines: `<key> has a lead on host <name> that is archived (<id>), but a doer or a reviewer of it may still run there.` and `Run mission retire <key> first: it archives them there. When it says that it cannot, archive them on host <name> by hand, then retire again.` The app's New mission reads these lines, so it knows them too; an app from before this shows the start as not known, in place of refused. And they no longer take a workspace that a host holds, also one with no tag: then they make one here.

The mark: the parked entry in `.lead-tokens.json` has a new field `archived`, the time a retire archived the lead itself. An entry without it reads as before: the lead may still run there. An older build reads an entry with it as one without.

Q47, choice A, approved 12-26. For a machine gone for good, the human can run `mission retire <key> --accept-late-risk`. Retire tries the route again, ignoring the cached offline mark. Only a failed open and a fresh report from home of one enabled, offline link matching the configured machine allow release. A disabled or missing link, a missing config entry, a timeout alone or a failure at home leaves the lead parked. If the link opens but its agent list keeps failing, retire refuses even with the flag. A host that lists agents gets the usual retire.

Mission takes back access here and leaves the unreachable machine alone. The ledger step records the actor, time, machine, lead and known crew. A prior retire may have cleared the crew before this change, so there can be other agents on that machine. The parked entry keeps known crew in `crew`. A locked write marks it `leftBehind`, freeing the mission. Older builds still see a hold. Current commands exclude those exact agents from the roster even when another mission opens that machine or home mirrors the old lead. The old lead and its doers may still work there when the machine comes back.

Known and left, low: a clock that goes back. The 90 s after a start that lost its answer are counted with the clock of this machine. When it is set back in that time, a retire lets that lead go at once if its host does not list it yet.

The same for `who` and `doctor`, on a second branch (one-lead-2):

| Command, when | Before | Now |
|---|---|---|
| `who @paseo-<id>`, a lead on a host | nothing, exit 1 | `@paseo-<id>: live (the lead of <key>, on host <name>). Ask it before you take its work.` |
| `who @paseo-<id>@<host>`, and this machine has a record of it too | `… no lead on another host has this name now. Its tasks and claims are free: …` | `… live (the lead of <key>, on another host). Ask it before you take its work.` (the known line) |
| `who` by both names, a lead that a retire could not archive | nothing, or `… free: take them …` | `… parked (the lead of <key>, on host <name>, that a retire could not archive: it may still run there). Run mission retire <key> when that host answers, before you take its work.` |
| The same, and a retire archived the lead itself | as above | `… archived, but parked (the lead of <key>, on host <name>: a doer or a reviewer of it may still run there). Run mission retire <key> before you take its work.` |
| `who <file>`, claimed by a mission whose lead is parked (a retire that stopped before it freed the claims) | `<file>: free (<key> claims <path>, but has no lead). Claim it: mission claim <mission> <file>` | `<file>: <key> claims <path>, and its lead <id> is parked on host <name>: it may still run there. Run mission retire <key> when that host answers, before you take its work.` The claim itself holds nobody, as before: `mission claim` takes the file |
| `who <file>`, the same, and a retire archived the lead itself | as above | `<file>: <key> claims <path>, and its lead <id> on host <name> is archived, but a doer or a reviewer of it may still run there. Run mission retire <key> before you take its work.` |
| `who` with no argument, the same two | `<path> <key> no lead: free` | `<path> <key> lead <id>@<name>, parked`, or `<path> <key> lead <id>@<name>, archived; a doer may still run there` |
| `who <file>`, `claim` and `terms --sweep`, a mission whose lead's token a stopped move holds | It had no lead: the file was free to claim | Its lead is live: the known lines with `(lead <id>@<name>, live)`, and `claim` refuses |
| `doctor`, a lead on a host and its workspace, with its host tag | `FIX … has no mission metadata`; `--fix` tagged it | no line |
| `doctor`, the workspace a retired lead left on a host | `WARN … is named like a mission but belongs to none`, with the advice to archive it | no line |
| `doctor`, two workspaces of one mission on one host | no line | `CONFLICT <key> 2 workspaces on host <id>: …`, exit 1, with the one to use |
| `doctor`, a workspace on a host with this machine's tag too | counted as one of this machine, with the advice to archive | `WARN <key> … also has the mission tag of this machine (an old mission doctor --fix)`, with `leave it: …` |

Known and left:
- `doctor --fix` still writes on a host when a workspace there has no host tag: it gives it this machine's mission tag and its name. It also writes the metadata of a lead there that has none, the same that a start writes. Main does both too.
- The `who` of the old core (`server/core/claims.ts`) does not know a lead on a host: by both names it ends with exit 1, and a file that its mission claims reads as free. The `mission` command has the new one.

The command as machine code (12-24, `mission-app/upgrade-command` `0c798157` joined; not installed). `bun run build` makes one file with Bun 1.5.0's `--aot`; it refuses another Bun. `--bytecode` is the way back. On 12-24 the reviewer built nine times from a clean tree after `bun install --frozen-lockfile`, always naming the output `mission`. All nine files had digest prefix `9a1fc0bc20f2efd0` and size 100,133,840 bytes. The output basename goes into the binary. The two earlier prefixes `ec5e8091` and `5a0bc9af` were never reproduced and remain unexplained. Install the file that passed the checks. An x86-64 without AVX, BMI or FMA runs it: the read commands, one write and the controller's start passed under an emulated CPU of 2008 that refuses those instructions. A linked host does not get this file: its `mission` is the small shim. Median against `ec108f7b`, rough numbers on a shared box at load 12 to 14: road 126 to 63 ms, status 1122 to 968 ms (most of it is the daemon's answer), the bare start 59 to 26 ms, the controller listens after 18 ms in place of 41, and holds 51 MB in place of 68.

A linked host (12-24, the human wants Mission's own daemon on two linked hosts and one controller at home; not installed anywhere). `"linkedHost": true` in a machine's config: `mission daemon start|stop|status` act on the daemon only, status prints `controller: on the home machine (this machine is a linked host)`, and `mission lead-mcp` refuses with exit 3. Start copies nothing from a Paseo beside it and leaves an existing daemon config as it is, so accounts set from home and the relay stay; the shell's `CLAUDE_CODE_OAUTH_TOKEN` never goes on. Without the word all is as before: every start copies the whole provider part of `paseoHome`, tokens too. `scripts/linked-host.sh` (kit, look, install, keep, check, undo) puts it on a host or updates the daemon there. For a container whose start script watches the daemon and the controller (one of the two hosts), `WORKER=` in the settings names that script: install puts a start script for a linked host there and stops the old daemon, and the container's next start makes the change. `$BACKUP/state` says how far it came; an install that is killed at any step goes on or goes back by itself. In a container that is its next start. Elsewhere it is a watcher: a service of the user's systemd until the install is over, also after a reboot when linger is on; with no systemd a second process, and `resume` by hand after a reboot. The way back is made of renames, so a full disk does not stop it. `undo-stopped` takes all back from the machine while the container stands. With two installs on one container, the newer goes back first, and `undo` refuses the other order. Two do not know this: `undo-stopped`, and the copy of the script that `ea5d0fa9` put on a host. An install takes itself back when home does not say `keep` in time. An undo puts the daemon home back as it was at the install; what ran since is kept in the backup folder. The hosts get branch `host-daemon-only` (`ea5d0fa9`: ec108f7b, what runs at home, and this change only). Proof on scratch homes, with a Paseo 0.21.0 host updated over the link, and with a made-up container (bwrap, a copy of the real start script, a supervisor that starts it again after 20 s): `dist/host-proof/` of that worktree. Not proved: podman itself and the public relay.

A new daemon beside a normal Paseo on one machine (12-26, tried on a made-up machine with a user systemd of its own: install, keep, undo, twice). The other Paseo keeps its process, its files and its command through all of it, and the new daemon has its own slice. Before the install, `look` counts the room disk by disk and refuses with what it needs and has (a new install wants about 2.3 GB: the server, npm's cache of it and 1 GB to live). It asks Node for the free room, so a disk's name does not matter, and npm's cache is beside the new server until that is there, whatever the machine sets for it: so it is on the disk that was counted, and nothing of it stays. Two installs at once on one machine are not supported, and nothing stops them (the script's text says so). Two daemons there share two things. One is the user's home: with the same user, the harnesses of both read and write the same files there (`~/.codex`, `~/.claude`: logins, settings, sessions). The other is the leads' port. When home links to that other Paseo, its broker holds 47100, and the link to the new daemon stays down: `mission new --host` then says that the link is down, and that the port (its number) may be taken there; the controller's log says it for sure. So give the new host a `"port"` of its own in home's config before it is linked; `look` tries that port for a new daemon, and says when it is in use there. A start waits for that link also when the lead would use the plugin's link and not the port. Undo leaves the server folder, the plugin folder, the backup, and what the harnesses of the new daemon wrote in the home (`~/.codex`). Kill point 14 was BAD once on 12-25: 26 of 26 runs since are OK, the cause was not found.

Codex watch and rotation. `mission-app/watch-plan` (`85667b03`) is on main; this mission owns it now. Both keepers share one memory of moves (`server/account-memory.ts`): an agent that one moved stays there for six hours against the other, unless its turn failed there since, and the other never sends it back to the account it left. A go-on and a move of one lead are ten minutes apart. A Paseo with no queue call (before 0.18.2) moves agents as before; a queue read that fails holds that agent and is said. The config takes the word's keys only when an account they name for new leads is proved; until then the config waits and the agents move. The memory is the file `.account-memory.json` in the ledger folder, so a restart of the controller keeps the moves, go-ons and limits (no agent text in it; a file that does not read is an empty memory). A limit read from that file holds a week at most from when it was found, and a usage reading or an answered heartbeat with room, ten minutes newer than it, drops it (said in the log); an agent that still shows the limit keeps it. That is for a limit whose reset was guessed: one whose error stated the time holds until then, whatever a reading shows. A refused login (Claude Code's own sentences for it, at the start of the turn's error: `REFUSED` in `src/mission/accounts.ts`; a bare 403 is none, it may be a proxy's or a model's) puts its account out as refused, with and without a strategy, until the model answered there after it: in a turn that ended, in one that still runs, or in a heartbeat. No reading and no time ends it. A week after the last turn of work that failed (a heartbeat's own failures do not count) the log says once that it goes on and which leads and doers still wait; from then on the account is asked once a day, so a new sign-in is noticed within a day, and it stays out for moves and new leads. An error older than a day starts none: the keepers take the error's own time from its agent's timeline, so a turn that was asked long ago and is refused now counts, and one that gives no time counts by its prompt. The sentences are in `test/fixtures/claude-login-words.txt`, from the strings of Claude Code 2.1.358; read them again for a new version. The usage limit's pattern is as narrow: the account's own sentence at the start of the error, also after "Error: ". The limit of one model (`MODEL_LIMIT`; the sentences are in `test/fixtures/limit-words.txt`) holds for agents on that model only, and the memory keeps it by account and model (`models` in its file). The agent that hit it, and others on that model there, move as for a limit of the account; with no account to go to they wait and are told to go on after the reset. The model is the one the error names, else the one the agent is set to. A new agent on it goes elsewhere: `mission start` picks another account, the first doer is blocked with the reason, and `mission doer start` is refused (new output, the lead's order of 12-25: "the account claude is at its fable limit until …: no doer of <key> starts on that model there. Name another with --model <provider/model>, or start it then"). A model's weekly window in the usage reading (Paseo's `weekly_model_…`; `shared/model-window.ts`) counts the same way; one whose name says no model we know (`weekly_model_omelette`) counts for everybody, `weekly_surface_…` for nobody. An agent whose model is not known (none, "default", an account only) counts every model's window and limit, as it may be on that one; `doer start` and the first doer refuse on a kept limit only for a model that is named. The commands and the controller read an entry of `models` with one function (`keptLimit`): a week at most from when it was found, none from ahead of now, none without a model. `mission doer start` asks which daemon holds the mission's workspace, as `mission start` does; the installed command did not pass that question on before (`cmds/link.ts`), so both read the limits of the home there. The Codex watch counts both for the model its word names. A reset said with an hour only ("resets 3pm") is the first such hour after the error for a limit of the week or of a model, as it may be a day ahead; for the others it stays the five-hour reading. Whether Claude Code leaves the day out within a day of the reset is not seen in its binary. This reading is right both ways only from the time of the error: the keepers take that from the agent's timeline (below); where only the agent's last change is known and it came after the reset, it is a day late. "Of the week" is judged by the limit's own name, not by a word later in the text. A reset with a year ("resets Jan 1, 2027, 12am") is taken as it says; that form is remembered from Claude Code's source, not seen in its binary. With no reset said: five hours, as for an account. A limit of a whole account that the memory still holds, whose agent moved away, is not read by `mission start`, the first doer or `doer start`, as before. Paseo keeps a failed turn's words as a message of the model ("[System Error] …"); the port marks it, so it is not taken for an answer, and its time is the time of the refusal. A refused account gets a heartbeat also when its usage reads: at the usual pace for a quarter of an hour, then each hour. An agent on it moves when another account has room; else it waits, which is said once by each controller, and it is told to go on once, over a restart too, when the refusal ends. A refusal may be the agent's own (its key, its settings): so a turn that runs is not moved for a refusal alone in its first ten minutes, a refused lead goes to no account it was refused on in the last six hours, waits ten minutes before a second move, and is told to go on once an hour and three times at most: then the log says once that it is told no more, until a turn of its own ends well. Not covered: `mission start` reads no agent's turn, so for up to a day an old error can send a new lead to another account while only running turns show that the login works; a doer that is refused everywhere still moves each ten minutes at most, about six failed turns an hour with no total bound (its own guard, `server/doer-heal.ts`). The reset of a limit is read from the time of the error in its agent's timeline, once for each error: a title or a label that is set later makes no limit longer. Where the timeline does not show the error, the first reading holds until the controller restarts. `mission start` reads no timeline, so it can still take an account out for up to a day too long when a stopped agent was touched after its reset; name the account then.
Known and left, all low (the review of 18e52e66, N5 to N10): (N5) `works()` reads one timeline a look for each agent that changed after a refusal, for as long as it holds, and so does an error whose timeline gives no time; one that gave its time is read once. (N6) A lead refused on one account at 09:00 and on the next at 11:00 does not go back to the first before 15:00, also when that one works again since 10:00. (N7) In the Codex watch the read of an error's time has no bound of its own (`callMs`), only the daemon client's: a host that hangs there holds that look. (N8) An agent's own message that starts with "[System Error]" is read as no answer, and one that Paseo joined to an earlier part of the answer is not seen as the error's time: the agent's last change counts then. (N9) The ten minutes of a running turn compare the host's clock with the controller's: a host ten minutes behind gives none. (N10) A running lead is still moved for an old refusal when its timeline does not read, when its last eight items hold no answer, call or thought, or when it sits in one command that began before a refusal older than ten minutes.
Known and left too (the review of c4b60ac6):
- (F2) When a model's limit says no reset, five hours are taken for it: with two token accounts that are both at the limit of the week, an agent goes back and forth between them, eight switches in 24 hours in the review's run, until the week's reset.
- (F3) An agent whose model is of no family we know counts every model's limit and may move for one that is not its own; and the model its last error names wins over one that `doer set` gave it, until its next turn.
- A first doer that is blocked because its model is at the limit does not start by itself after the reset: the human retries it (`mission doer retry`).
This changes what happens today, also with no strategy in the config (the lead's order, 12-25): before, an agent whose login was refused stayed where it was, with no word. A failed turn is compared with the agent's own last change at the move, not with this controller's clock. A lead that stops on the account it was taken off is said once, and moves again six hours after that move was asked. Doers are moved by their recovery only.

Rotation strategy (12-24, the human, Q38: "Cùng loại trước, rồi đến danh sách; Dừng và chuyển ngay; Ở lại đến khi xong việc"). `rotationStrategy` in the config, beside `rotation`, is one word for the leads, their doers and the Project chat (`shared/rotation-strategy.ts`). It is not in the live config: with none, all is as before.

- `fallback`: `configured` (as before), `same-family-first` (the human's), `same-family-only`. It also picks the account a new lead starts on. With the last two, when what the accounts are built on does not read, no lead or doer moves in that look (said once until it reads), and a new lead starts on the config's own account, or a free one that is plainly the same (`claude`, `codex`).
- `running`: `after-turn` (as before), `interrupt` (the human's).
- `recover`: `stay` (as before, and the human's).
- Which mode a lead has after a move (12-27, live on smith since 09:04 UTC): to the other kind of account it goes only with a mode that is known there, Claude `auto` to Codex `auto-review` and back. Another mode, no list of modes from that account, or an account of a kind that Mission does not know: the lead stays for this look, the controller's log says why once, and the next look tries again. Before, it could go with no mode, and then the settings of the Codex home decided.
- A value that is not known here (`ask`, `return-after-turn` are not built) keeps what was before, and the controller's log says so once. `.lead-mcp.json` lists the values this controller can do as `rotationStrategy`: the app offers only those.

A move that stops a turn (`server/interrupt.ts`) writes each step to `.move-<hash>.json` in the ledger folder before it does it: the facts (turn, accounts, HEAD, branch, first changed paths), no text. It stops the turn, reads Git again, and switches with one message under a fixed id, so a restart or a lost answer at any call gives one stop, one move, one message. The message tells the agent what Git showed and to check the stopped command before running it again; the controller repeats nothing. These are not stopped and move after their turn, and the log says why: a message in the queue, an open question, a Git command that holds the index for more than 3 s, an agent on a linked host (its Git does not read from here), a folder that does not read, a daemon that does not say it has the queue and the switch under a message id. A failure before the stop is sent leaves nothing under way, and the next look plans the agent again; the same failure is said once, and after five looks the move goes after the turn. A turn that goes on after it was asked to stop is asked five times more at most (counted by each start of the controller); then the move waits for its end. A move file that does not read is said once for each start of the controller and stays there for a human. When the daemon refuses the move after the stop, the agent is told to go on where it is, and its next move waits for the turn. The Codex watch keeps its own way: after the turn.

The human chose B on `ask-doer-paths` at 00:02 UTC on 2026-12-24. For Claude auto and explicit auto-review, leads decide each tool prompt against the brief, including outside, unresolved, symlink and unverifiable remote paths. Give a reason to allow or deny. Keep `d818bbaa` safeguards for Codex Default Permissions and ambiguous auto profiles. Native permissions, plans, questions, mode changes and irreversible actions keep their existing rules.

Included in live-9. `4650903c` removes file tracking from agent instructions and tool lists while preserving human CLI commands and historical ledgers. `14bbad82` names the original handoff file for all three doer slots after a rename.

Accepted manager review in `0159182b` with the retry fix in `1f00ab3b`. After a rejected push, the current owner can retry the same SHA or rebase and register a new SHA. A changed SHA requires fresh passing proof. See docs/research/mediator-2/manager-tool.md for the limits of correction capture and cut handling.

### Earlier decisions
Pilot (12-23): A requested doer is a Mission doer. Verify role, mission and live id. On failed dispatch leave new implementation unassigned and report the error. Preserve existing work. The approved noninteractive launcher fix is live. Only tool-max was reloaded and verified. Older providers still need a fresh launch at a safe checkpoint. Check with bun scripts/tool-path-probe.ts --need <lead-id> after a fresh provider launch.
Doer: 862531bd-09b6-400c-b4cc-9a96496ffcec (2026-12-29) Core and account routing evidence in the existing d2 worktree.; second: 817f5171-c547-4218-a2b9-cb4f2ea898d9 (2026-12-30) Independently checks the Smith operator route and Cloudflare behavior in d3.; third: 4db49f5f-2633-4416-87e1-223a742c7ce7 (2026-12-30) Independently reviews preservation and linked rules in d4.; fourth: 8ffbabc3-8bb6-405e-82fd-abe80c8fdc95 (2026-12-31) The DeepSeek doers cannot run until OpenCode Go resets about Jan 3. The human chose one Opus builder, Q89 A.; fifth: 0c407909-94f3-42af-abd3-0f73695b6318 (2027-01-01) The human's setup of 01-01: doers on Sonnet. It takes over from 8ffbabc.

2b846a0a completed the idle handoff at ebaa71fe on 12-29. No tests were running when the slot was released. The lead wording passed 13 assertions. Both stream opens timed out. The binary builds and full suite still need proof.

Previous staff closed at retirement. Before: 346dfe6d and 33f00740 (2026-12-28), order 132, the repairs of move-account, is independent of the first doer's small legs and needs a worktree of its own. Both Codex Astra high. Before them the DeepSeek doers 58aa4a50 and e4418a01, stopped 12-28 16:29, and 1a0340b5. The human, 12-21 13:01: one main doer for focus work; the lead talks and takes every interruption.
Roles (the human, 12-22 04:2x): "approved. do that now" — the final design docs/research/mediator-2/roles.md, with the new command mission doer start|stop|set.
CLI output changed by roles-build.2 under that yes: a write below the caller's level is refused with one line and its next step ("a doer cannot cut a leg of <key>. Put it in your report to the lead."); a doer's now, done, open, close, claim and free follow roles.md; a lead that mission start did not tag, and a caller with no agent id and no terminal, read only (MISSION_HUMAN=1 says a script with no id is the human's). Golden "board of a day": its untagged lead's line is the human's now.
CLI output changed by roles-build.3 under that yes: an agent's shell refuses steer and gate ("an agent's shell cannot cut a leg of <key>: use the mission tool mission_leg."); retire is the human's ("only the human may retire <key>. Ask the human."); new tool mission_inbox, and mission_leg takes under.
CLI output changed by roles-build.4 under that yes: new command mission doer start|stop|set (the lead's, level 2, through its mission tool mission_doer; config doer and doerModes, the doer cap; each writes a decided: line). USAGE is not changed.
CLI output changed by the lead-born fix (go-live blocker, 12-22) under that yes: a lead with no tag is its mission's lead when it is the only open lead here and it steered a leg of it (a leg line by it, state next, ask or cut); mission doctor adds "lead <id7> would not lead <key>" for a lead whose tag of its mission is not a lead's.
CLI output changed by the doctor --fix gate (the lead, 12-22 11:3x): --fix is the human's (a real terminal, no agent id); an agent, a far lead's token or a caller with no terminal gets "doctor --fix changes every mission's Paseo records: the human runs it. Add an ask leg." The dry run is open to all.
CLI output changed by the beside-daemon fix (go-live blocker, the lead 12-22 11:37): who.ts reads an agent's record from this daemon's home and the one beside it while that runs (both cores; the plugin and the bin give the server core otherHome), so a doer of the other daemon is known; mission doctor's "no record" line says "in the Paseo homes here", and a far doer (no record here, its mission's lead token here) gets no line.
CLI output changed by 4b under the roles yes (12-22 04:2x; "Answers a doer's permission prompt ... each answer is a decided: note"): mission doer answer <key> allow|deny "<why>" [--id <id>] [--ask <id>] answers the doer's open prompt (Paseo respondToPermission) and writes "decided: doer <id> answer <verdict> <prompt>: <why>". Allow of a mode change, of a plan (its approval leaves plan mode) or of a file outside the doer's folder is refused (the human's: an ask leg, "ask-doer"); allow of a question is refused (answer it in Paseo's question view). --ask takes a prompt's whole id; only a doer who.ts knows gets an answer; the answer waits for the daemon's resolution, and no decided: line follows one the human resolved first. The doer usage line and the mission_doer tool add answer.
CLI output changed by slice 5 (rules text, under the roles yes 12-22 04:2x and the lead's slice list): mission rules' Mediator block runs the doer with the mission_doer tool (start, stop, set, answer; second and id when two) and Paseo's subscribe_agent (no notifyOnFinish; Paseo 0.22.3 has none), with Paseo and decided: notes on a far host; the lead allows only work in the worktree the brief allows, reads a Bash prompt in full, and sends a deploy, a push to a shared branch, a delete, a write outside the worktree or another irreversible step to the human as an ask leg (the lead, 12-22 12:5x), and the doer takes the next ready leg in the same turn (its turn ends on a block, an ask leg or no ready leg). docs/research/mediator-2/prompt-next.md holds the same text.
CLI output changed by doer-worktree (the lead 12-22; roles.md Worktrees): `mission doer start --second` makes the second doer's worktree beside the mission's, on <mission branch>-d2 (Paseo branches it off refs/heads/<mission branch>; its workspace gets the metadata doerTree {key, branch}, the proof that it is the mission's, as a ledger note is free text), starts the doer there and writes "doer worktree: <dir> on <branch> for <id>"; its first line adds "; its worktree: <dir> on <branch> (<how>)". It takes again only a worktree the ledger names for the mission on that branch, whose workspace has that tag, still on that branch, with no agent in it and no mission's workspace; a branch of that name with no worktree is refused; else one line says why. A mission with no worktree gets no second doer (one line). `mission doer stop` of that doer says "doer worktree removed: <dir> and its branch <branch>" (workspace archived, git worktree remove, git update-ref -d of the branch only while it still points at the commit checked, a "doer worktree gone:" step) only when the folder is the doer's own tagged workspace, no other agent or workspace uses it, its HEAD is on its branch, it holds no uncommitted change and no ignored .env file, and its commits are in the mission's branch or origin/main; else "doer worktree kept: <dir> on <branch> (<why>)". A folder gone already: "doer worktree gone already" and its branch is left. A retire does not remove it yet; a start whose Paseo run fails leaves a new worktree the ledger does not name.
Pair UX and talk (the human, 12-22 02:5x, yes to mobile-ux): "most of the time I may not care about the doer, but I'll want to see them when I need to". The doer stays behind a card in the lead's chat; inner and peer messages are grey lines. What the human says to the doer directly must reach the lead (backward talk), as memory, not as chatter: "Mediator doesn't and shouldn't be too talkative but memory should be acquired". At most 2 doers. A held message steers after 10 min; the human can send it at once ("the 10 mins can also be enforced by human to speed things up").
CLI output changed by doer-cap under that yes ("At most 2 doers", 12-22 02:5x): `mission rules` adds "One doer. A second only with a reason on the Doer line: Doer: <id> (<date>); second: <id> (<date>) <why>." and "mission refuses a third doer's writes."; its replace line says "close it, then write the new id". A write of a second doer with no reason, or of a third, is refused with one line (test/tinker/doer-cap.test.ts).
CLI output changed by steer-window under the same yes ("A held message steers after 10 min"): the window's default is 10 min, not 15, so `mission rules` (mediator on, no mediatorWindow in the config) says 10 and `mission send` says a held note goes 10 min after the window opens (counted at the ledger's whole second). A batch whose window closes while its lead's turn runs interrupts a Claude lead and steers a Codex lead (Paseo may run that steer as a new turn that replaces the running one, as for a note that names a Codex skill: then it acts as an interrupt), never while the lead has a permission prompt open (an interrupt would clear it and a Codex steer deny it): that batch queues; a profile that extends claude or codex counts as it (the daemon's providerBases); any other harness, and an idle lead, get a queued send. Only a word of the human closes the window at once ("send at once" is the human's, roles.md; a lead's --now does not), and the held notes then queue behind the turn that word started; a word that lands while the delivery is on its way makes it queue too. A word sent by a script with no terminal does not close the window. The batch line keeps the turn it chose, so a retry sends the same request; a retry that would interrupt or steer waits while the lead runs and the human spoke after its first note, its queue holds mail, its harness changed, a permission prompt is open, or the mediator is not on; idle, it goes as it was once its queue is empty. A send whose receipt Paseo keeps pending a minute (agent_request_outcome_unknown) is void, and its notes go again in a new delivery (at least once: the lead may get them twice). Mail still waiting in the lead's queue makes the next batch queue behind it. An idle delivery never breaks in: a lead that its own daemon does not now read as idle keeps the notes for their window. Lines in one ledger second keep their ledger order (test/mediator.test.ts, test/tinker/mail.test.ts, test/send-mediator.test.ts).
CLI output changed by live-7b fix 2 (the lead 12-22 16:4x, from the human's rule 12-16: reversible steps go; only a step that cannot be undone is an ask leg): `mission rules`' line "A deploy, a push to a shared branch, a delete, a write outside the worktree or another irreversible step is the human's: ..." is now "A step that cannot be undone is the human's: an ask leg, even when mission_doer would let it through. A step you can undo goes: a push to main, a deploy you can roll back. Cannot be undone: a delete with no copy, a message sent outside, a write outside the worktree with no way back."
Lead's yes 12-22 16:0x: road --memory (new flag; plain road unchanged); doer notes the human's words at once (rule line).
CLI output changed by memory-build under that yes (docs/research/mediator-2/memory.md): `mission road <key> --memory` prints the memory of a mission in both cores: "Memory of <key>: ..." with every human: and decided: note, newest first, one line each cut at 200 signs (a human: note that starts "(replaces MM-DD HH:MM)" hides the one earlier human: note of that time, its spoken time or else its ledger minute; with two that match it hides none), then "Fresh: ..." with found:, how: and evidence: of a leg that is now, next or ask or done in the last 24 h, from its life since its last cut, and dead end: of the last 7 days, then "More: mission leg show <key> <leg>"; none of them: one line "Memory of <key>: none yet ...". It keeps to 16,000 signs as printed: past it the oldest fresh notes over 4,000 signs give way, then the oldest decided: notes fold into one line "… N older decided: notes fold here: mission road <key> --memory --all", then more fresh notes; human: never. `--memory --all` prints every note with no budget. Plain `mission road` is byte for byte as before (test/tinker/memory.test.ts). The SessionStart hook (home, private home and the far shim) puts that block between the road and the open streams when it has a note. A doer at home, which got no hook text before, now gets the now legs it took ("Your leg: <leg> (now): <text>" and "Its card: mission leg show <key> <leg>", or "No leg of <key> is yours now: ..."), the block, and the open streams of its legs, no rules; a far doer gets nothing yet. The MCP road tool (plugin and lead MCP) takes memory: true. The lead rules' brief part gets two lines: "Put this line in the brief: Write each word the human says to you as a note on your leg at once, before you act: mission note <key> <leg> "human: (<MM-DD HH:MM>, to the doer) '<the words>'". Send the lead no message for it."
live-7 12-22 16:35: bin + release at 5484cc53, controller restarted, vibea shim written; vibea2 has no workspace yet. Undo: sh dist/mediator-2/goback-7.sh 5484cc53. Rolled back 12-22 16:43 (the tool path failed on Paseo 0.22.3); live-7b (main cd0e3836) fixes it and waits on the human's yes.
CLI output changed by the live-7b ask-shell-legs commit (the lead 12-22 16:5x: a separate commit, dropped if the human says no to ask-shell-legs): a lead's shell no longer gets "an agent's shell cannot <act> of <key>: use the mission tool mission_<cmd>." for leg next, ask, cut, add, --after, --waits, --under, ledger --verify or inbox; only the doer controls (start, stop, set, answer) still get it.
The human, 13:04: no hand-offs or shared files inside a mission; the lead does mostly read-only, small recoverable work;
the doer makes the mission meet its goal (builds, commits, ships). Text: docs/research/mediator-2/doer-rules.md.

## Doer recovery

The account keeper resumes a doer at most once in ten minutes, as it does a lead (`TOLD_MS`, `server/rotation.ts`). The time is in the doer's receipt beside its ledger, so a controller restart keeps it. A move to another account waits as long after another move of that doer (both accounts can fail at once), and the log says it once; it does not wait after a resume. Known limits, neither reachable on Paseo 0.22.4:

- A switch that fails inside Paseo stays first in the agent's held queue, and each later message tries it again and waits. Mission takes its own failed switch out, known by its message id, while the agent rests on its old account (`server/account-memory.ts` failed, `server/doer-heal.ts` takeBack, `server/interrupt.ts` for a stopped turn). What waited behind it then goes out in one turn (Paseo's promote with "steer", which cuts no turn; tried on 0.22.3). It is asked again at each look until Paseo says how many messages there are, also after a restart ("behind" in `.account-memory.json`).
- That account is not tried again for ten minutes, then an hour, then six hours; another one with room is taken at once. One line for each try after the first.
- When it does not come out, or has no id that Mission knows (a move of before this, a person's), the agent is held and gets nothing; it is said once. A person ends it: take the switch out of the queue in Paseo.
- Paseo takes a message id once. A doer's move has the account and the try in its id, so another account in the same turn, or a later try, is a message of its own.
- Open: a second switch (a person's) behind the failed one. The first comes out; the second stands first then, and what waits behind it stays held.
- Open: a helper with no labels that the Codex watch moved, and whose switch failed: the rotation looks at leads and doers only. The watch is a dry run today.
- Open: a controller that stops between the count of a doer's failed try and its receipt counts that try twice, so the next one comes later.
- Open: the Codex watch's own switch is taken out by the rotation's look only, so not while the config has no rotation; the watch itself asks again after its own `RETRY_MS`. A doer's switch whose answer was lost stays "unconfirmed" until a person looks.
- A doer record with no `lastUserMessageAt` is known by its error text alone, so a later stop with the same text is not resumed (`server/doer-heal.ts`).
- Open: a doer that is left on the old host after its lead moved holds back the new doers of that mission: each stays, and the controller's log names the one that has no place. The way out: the lead stops it (`mission doer stop <key> --id <id>`).
- A daemon clock more than an hour behind can end the search for a resume's message too early; the doer then stays held, and nothing is sent twice (`server/daemon-port.ts`).

## Five doers (12-24, the human)

The human, 12-24 08:45: "let's raise the limit to 5 doers max", "for all". This replaces the limit of three of 12-23 (ask-mediator-plan). The limit is `MAX_DOERS` and the places are `ORDINALS` in `shared/doer-slots.ts`; the flags, tool fields, page labels, both cores, remote grants and doer recovery read them there.

Start with one. Add a doer only for an independent ready leg, with the flag of the next free place: `--second`, `--third`, `--fourth` or `--fifth` `"<why>"`. The mission_doer tool takes the same names as fields. Stop, set and answer take id when several are active. Keep the live ids on one line in creation order.

    Doer: <id> (<date>); second: <id> (<date>) <why>; third: <id> (<date>) <why>; fourth: <id> (<date>) <why>; fifth: <id> (<date>) <why>

A sixth cannot write. Doers here and on other hosts count together. The first can still work from a legacy page. Each other one requires a reason on that line that no earlier one has. Each works on a separate branch. A stop frees its place without moving another doer, and prints the line for those left. The sibling trees use -d2 to -d5 with the same ownership, cleanliness and merge checks. A lead on another host starts as many there from slice crew-far on (next part). This supersedes the earlier two-doer limit.

## Places of the doers (12-25, leg crew, slice crew-far; not installed)

Each doer holds a place that Mission gave it (docs/research/mediator-2/crew.md; model tla/crew.tla.ts). A mission whose lead runs on a
linked host now has doers two to five there, each in a worktree of its own on that host. The first start of the new command writes
`.<slug>.crew` beside the ledger; an older command does not read it.

Before a way back to the older command: stop doers 2 to 5 on linked hosts with the new command. The older one knows only one doer
there: it would leave the others and their worktrees with nobody to stop them. The file may stay. When the new command is back, a doer
that the older one started has no place yet and cannot write from a linked host: the next `doer start` or `doer stop` of its mission
takes it in, while there is room under five.

`doer start` and `doer stop` are now one code (src/mission/doer-cmds.ts) for the lead's mission tool and for the command: the plugin's
core checks who asks and hands them over. Before, a lost reply at home had two outcomes, by who had asked.

Output that is new, none of the old lines changed: `doer start --second` to `--fifth` work on a linked host (they were refused); `doer stop
--id` of a start that was not finished says the place is free; new refusals name an unfinished start, a host that did not answer, a
lost places file, and a write by an agent with no place.

Left on purpose, both low (review of 65710e2e): `mission` from an agent's shell with `PASEO_AGENT_ID` set reaches `doer start` and
`stop` as if it were the mission tool (server/core/cli.ts `tool:`), as it did before this slice; and the terminal of a host gives a line
with a bare carriage return in it ("a\rb") back as its first part (server/term-run.ts), with the line count unchanged.

The human's yes to new commands (12-25, leg ask-crew-verbs, through the lead): four commands, `mission doer adopt`, `mission doer close`,
`mission doer start … --reviewer` and `mission verdict`, and the new crew lines in `mission status` and `mission road`. Their words and
forms are in sections 4 and 5 of the crew design, with the lead's four changes (a lost places file is never read as empty; a chat for the
human is counted, not hidden; the reviewer's default comes from the config; only a person or the lead frees a place on a lost host, never
a time limit). No other command and no other output changes by it. adopt, close and the lines are slice crew-see; the reviewer and the
verdict are crew-review.

The human's yes to the names `mission pin` and `mission unpin` (12-25 15:43 UTC, Project chat): "looks right, but I can also unpin myself, right?". They can: with the same command in a terminal, and with Unpin in the app.

Slice crew-see (12-25, not installed; docs/research/mediator-2/crew.md "An agent with no place" has the rules and what it cannot see). The
controller looks each minute for agents that work for a mission and hold no place, on every linked host. New output: `mission status` and
`mission road` get lines `doers N of 5: …`, `not registered: …`, one with the two commands, `chats for the human: …` and one when the
controller has not looked for 5 minutes; a mission with one doer or none and no such agent has none of them. The lead gets one message
per agent. The mission_doer tool takes `adopt` and `close`. To free a place on a host that is lost: "A host that never comes back" there.
A way back to an older command: it does not read `.<slug>.strays`; an adopted doer is to it a doer by its label and birth tag, but it
counts it from its birth: when that is before the first doer's, the page's Doer: line has to be put in the order of birth.

Slice crew-review (12-25, not installed; crew.md "The reviewer" has the rules and the limits). One reviewer for each mission:
`mission doer start <key> "<brief>" --reviewer` (the mission_doer tool takes `reviewer`), and `mission verdict <key> <leg> pass|return <sha> "<why>"`
(new tool mission_verdict). New output: the line `reviewer: <id>, <host>` in `mission status` and `mission road`, only when there is one. The
install must put the `reviewer` word in the config, or a start of one is refused: the human's rule for reviews is Fable 5.2, high, auto. In the
new tool changes the kit that a linked host's plugin is checked by (server/managed-peer.ts expectedKit): a managed host needs the same build in
the same step, or its link is refused as incompatible. In the
plugin each `mission doer` command now runs in the app (src/mission/doer-cmds.ts); the core only reads the words. A way back to an older command: it
does not read `.<slug>.reviewer`, and its status shows no reviewer; stop the reviewer before it.

The install of crew-review is one step: the controller, the plugin, the command and each linked host together. An older command or controller
beside the new one takes the reviewer for an agent with no place or for a doer: its look lists it as not registered, its `doer adopt` makes it
a doer that can take a leg, its `doer close` archives it and leaves its place, and its `retire` leaves it alive. Before a way back: stop each
reviewer with the new command (`mission doer stop <key> --id <id>`), then go back. The human's word on the review of 13e10dfe (12-25, through the
lead): its three findings are fixed, none is left as a limit: a place file that does not read gives no verdict; a commit that the reviewer's
own worktree made gets none, whatever branch has it; an agent's shell gives none. The usage line of `mission doer` names `--reviewer` once,
for start and adopt.

Slice stop-gone (12-25, not installed; crew.md "A doer that is closed or gone"). `mission doer stop` frees the place of a doer that is closed
or gone; before, Paseo's "Agent not found" ended it, and the place stayed taken (the live case: a doer of create/tool-max, closed since
12-23). The old lines stay as they are. New ones, only in these cases: `Paseo has doer <id> closed: no turn to end`; `the place of doer <id> of <key> is free: Paseo lists it no more; N open streams logged` (the
words crew-review has for a reviewer); `… revoked, closed in Paseo, which does not archive it`; and the refusals that name a daemon that did not answer, or more
than one such place. A stop of a doer at rest no longer asks Paseo to end its turn.
After its review (12-26): a stop also ends a doer that Paseo lists at rest or with an error and has not loaded (new line: `Paseo has doer <id> at rest: no
turn to end`); the other Paseo of this machine is named (`the Paseo daemon in <home> does not answer`) when it is not reached and has a record of that
doer (crew.md says what a person does when it is off for good); a short id that fits a doer and the reviewer asks for more of it. The plugin's socket speaks
version 8: a command and a plugin of two builds do not talk, and the command opens its own link, as at each change of that number.

Slice crew-door (12-26, not installed; crew.md "The crew door" has the rules and what it does not see). Two things change. A lead, a doer and a
reviewer in Claude Code start an agent only through Mission: Paseo's `create_agent`, `paseo run` and `paseo agent run` are refused with a line that
names Mission's way for each place. And a doer's labels alone give no place, also when its lead made it: only the birth tag, the page's Doer: line or an adopt
does. A chat for the human (label `for=human`, no mission labels) may still be started. The same hook refuses Paseo's `get_agent_activity` for a lead,
a doer, a reviewer and the project's chat, since it reads a whole chat and stops Paseo for everybody; its line names `paseo logs <id> --tail 20 --json`.

Output: no command and no form changes. Three lines have other words. The refusal of a stop whose daemon did not answer has one part more: "Gone for
good? A host: the human moves the mission with mission start. A Paseo daemon: start it once for this stop". The plugin's refusal of a doer for a
lead on another host names that lead, not Paseo. And `mission doer answer` for a doer with no place said "(no tag, no Doer: line, not made
by its lead)" and says "(no tag, no Doer: line)" now. `mission doctor` has a new reason in its present row: "its lead <id> made it past mission doer
start". An agent with only a doer's labels gets the present "read only. Ask its lead" line, and shows as "not registered" in status and road.

`mission doctor` has new rows `hooks    <account folder>: …`, only for an account with no hooks or with one taken out, each with the command to run.
`mission-setup` has two new words, `--hooks-again` and `--undo`, and one line for each settings file it changes (crew.md "Where the hooks are").

Before the install: each doer that has only its labels is put on its page's Doer: line, adopted or stopped, or it cannot write afterwards. The
installer runs `bun bin/mission-setup.ts`, which writes to the settings.json of every Claude account that the Paseo configs of this machine name.
Those files are the human's, so it needs the human's yes. For a linked host: `mission-setup --host <name>`.

Who changes at the install: a lead or a doer on `~/.claude` gets the new matcher only. One on another account folder gets hooks of Mission for the
first time: the guard, and also Stop (the goal loop holds its turn), the rules after a compaction, and held mail. On the machine of this mission
that was three accounts (12-26), and three of the ten sessions of missions ran on one of them. A running session reads the file at once, not at its next start,
so do it at a quiet time. The install counts as kept only after one harmless refused start in a live lead and one in a doer: code mode was not tried.

With this release, `bun bin/mission-setup.ts --undo` takes back only the last run that changed settings.
Before putting back an older release, remove Mission hooks from all listed accounts with
`bun bin/mission-setup.ts --remove --no-launchers --no-skill` and on each linked machine with
`bun bin/mission-setup.ts --host <name> --remove`. For an exact rollback across runs, compare each file with
its first applicable dated copy and keep later edits. Check every refusal before going back.
The older setup handles only the default account. The places and the tags read the same in the older command, and it lets the label-only doers
write again. A private home that the new build opened has the new matcher in `.claude/settings.json`, and an older build refuses to open it. Take the key `hooks` out of that file: the older build
writes its own at the next open. The older hook takes the new matcher in `~/.claude/settings.json` as it is and lets `create_agent` pass.

## Accounts in the daemon's config (12-25, leg keep-accounts; not installed)

Until now each `mission daemon start`, also one with the daemon running, wrote the home's config.json anew from the live Paseo's. The
install of `087b5c89` so dropped two accounts that the app had added in the running daemon. Now:

- `.carried-accounts` (0600) keeps the names of the live accounts (agents.providers) at the last carry and a hash of each part (with a
  random salt), no value. So a start knows: only here and never carried: added here, stays. Only here and carried once: removed there, goes. Only there
  and carried once: retired here, stays away. Only there and never carried: new, comes.
- Both have it: the side that changed a part since the last carry has the word, part by part (a pause here and a new login there both
  hold). Both changed the same part: this home's stays, because the human set it in Mission's app and the running agents use it.
- A start while the daemon runs writes nothing of the config in the home, no plugin settings and no plugin either; only `.accounts-said`, the hash of a
  line it said, so that it says it once. The daemon writes config.json itself at each change
  of a setting and reads a carry only when it starts, so nobody needs the write; a reload would have taken accounts from running agents.
  The next start with the daemon down carries. The line "its config changed since it started" also says that a carry waits.
- The live config is gone: its accounts go as before and are named, those added here stay. When the last carry is not known all stay,
  and one line names them.
- That file is good only for the start it was written with: it also holds the hash in `.config-started`, which each start that starts a
  daemon writes, an older version's too. An older one does not write it into `.carried-accounts`, so after it the last carry counts as
  not known. What the running daemon writes into config.json changes neither file, so it does not matter to this test. What the test
  does not see: an older version's `daemon start` while the daemon runs (it writes the config and no hash). The way back script does just
  that, so it removes `.carried-accounts` first. That older start also drops the accounts that were added here, as on 12-25: the way
  back script copies them before it and puts them back after it through the running daemon, and says so when that did not work.
- A pid file is there and Paseo cannot say whether the daemon runs: refused before anything is written. The daemon ended between that
  look and the start: it started on the config as it was, and a line says that nothing was carried.

What a start cannot tell: at the first start of this version nothing is known of the last carry, so no account goes, one that only the
live config has comes, and one that is not the same stays as here; one line names them all, at a start while the daemon runs too (once, `.accounts-said` keeps its
hash), so an install shows them. The line gives the way to take one from the live config: with the daemon stopped, its name out of
agents.providers in config.json and out of accounts in `.carried-accounts`; not by a removal in Accounts, which means "retired here", and
not by a removal of that file, which brings back every account that was retired here. An account that was retired here and
later added again on the live side under the same name stays away (add it in Accounts). An account that was removed and made again
under the same name between two starts reads as changed.

What a carry still takes from the live config, so that a change made in this home is lost at the next start: agentProfiles (the
defaults the app keeps for each account), terminalProfiles, plugins and pluginsEnabled (not the plugins' settings: next part), metadataGeneration,
appendSystemPrompt, the tools, usage and git settings, relay, mcpServer, cors, autoArchiveAfterMerge, resume and idle cleanup, app,
dictation and voice. None takes a login from a running agent. Mission's own parts (OWN in cmds/daemon.ts) stay.

Known and left: the line "its config changed since it started" also comes after a change that the running daemon made and uses
already (an account added in the app). No restart is needed for those. A carry that the pinned server refuses only because of a merge
(`command` taken off here, `extends` changed there) stops each start and names the live config. A start cut between config.json and
`.carried-accounts`, with a live change before the next one, keeps the middle login for good. Two starts at the same moment write the same
files, but the second may still replace config.json after the first one's daemon is up. A pid that another process got in the same boot
reads as a running daemon. An account retired here that the live `agents.metadataGeneration` names stays named there.

## The plugins' settings and folders at a daemon start (12-25, leg keep-plugins; not installed)

Each `mission daemon start` with the daemon down put the live home's `plugin-settings` over the ones of Mission's home, and removed them when
the live home had none. A setting made in the app on Mission's daemon went that way (found by mission/app: genui's extra folders, empty
pictures). Now, file by file:

- None here: the live one comes, as a file (never a link). One here that no start copied, or that was changed here since: it stays, whatever
  the live home has. One here that is still what a start copied: a live change of it comes. The live home has none: nothing here changes.
- `.carried-plugin-settings` (0600) keeps, for each file a start copied, a salted hash of it, no value. It is written before the files, with the
  hash before and after, so a start that is cut between them still knows its own copies. A file that is seen changed here leaves the record,
  and is this home's from then on.
- The first start of this version knows no copies: all that is here stays, also what an older start copied, and a live change of those files
  does not come any more. To take the live one: with the daemon stopped, remove the file here, then start.
- The live config is gone: the files that a start copied and nobody changed go; with no record none goes.
- A plugin whose new version rewrites its settings (Paseo's migrate) changed them here: they stay this home's.
- An older version's start still puts the live settings over all of them. Before a way back, copy `plugin-settings` away.
- What cannot be cleaned up stays, and stops no start: a folder with no write right, an old copy. A settings file here that does not read is
  the human's own. A link at `carried-plugins`, or in it, is not followed when old copies go.
- The copy that another start makes at the same time stays; one of a start that is over goes. A cut one whose process number another
  program took since stays as long as that program runs.
- A plugin's copy that is there but empty, or that lacks a file the live install has, is made again from that install; what the plugin wrote
  in it goes then. So it is too when the plugin adds a file to its live install folder later. A file that is changed or cut short is not seen: only names are compared.

The folder a plugin runs from: an install by the live Paseo is in `<live home>/plugins/<id>/<uuid>`, and its next update of that plugin removes
the folder (Paseo 0.22.3, plugins/index.js updateSource, managed-source.js removeVersion; shown with that code in made-up homes). Mission's
config named that folder, so its daemon lost the plugin at the next load. Now a start copies the folder to `carried-plugins/<id>/<uuid>` in
Mission's home, once for each install, and the config names the copy; a new install there comes with the next start with the daemon down, and
the copy before goes. A disabled plugin is copied too, so that it can be turned on. A path outside such a folder stays as it is. A copy that
fails does not stop the start: the plugin runs from the live home as before, and a line says so. Until the first start of this version the
path is the old one. An older version's start names the live folder again; it leaves the copies.

A linked host: a start there touches no plugin setting and no plugin path (its home machine writes them), and forgets what was copied before
the machine was one. A path that points into another Paseo's home on that machine stays such a path.

## The way back to a linked host after a standstill (12-25, leg broker-port; not installed)

The broker on a host holds the lead port. After a standstill of home its tunnel is gone and home starts a new one. Paseo there gives a
terminal only in a workspace that is not archived; the broker's key is of one workspace, and where somebody archived it each start made a
new one. The old broker was looked for in the archived one only, so it was not found, and held the port until it went by itself (LONE_MS,
2 min after the last stream). Seen on two hosts; one had 148 such workspaces.
- A start ends the brokers on its folder in every workspace, and waits up to 8 s for the port. A list or a kill that fails is one line in
  the controller's log.
- It uses the first workspace, else the oldest of the others there, else a new one. Once it is up, the other empty ones on the folder are
  archived, one at a time and at most 20 at a start; the log line says how many are left and how many of those are in use ("20 archived, 128 left, 3 of them in use"; one that was not looked at yet can be in use too),
  and the next start of the broker takes the next 20. Not measured: the time it takes on a real host, and the load on its Paseo.
- One with another terminal or an agent stays: an archive ends both. The two lists are read again right before each archive: two
  more questions over the link for each. Something opened between that reading and the archive, a moment later, is still lost.
- Paseo 0.21.1 answers a list of terminals that failed with an empty one. So a list without the broker's own new terminal archives nothing,
  and a round it happens in ends there. A failed list of agents is an error in 0.21.1 and in 0.22.3, with the same end.
- A clone that is a git worktree is left alone, with all its old workspaces: Paseo runs the project's teardown commands when it archives a
  workspace of a worktree it made. Its list does say which one it made (worktreeSlug); the broker does not read that, and leaves both alone.
- Only a terminal named exactly "mission broker" is a broker's. "tail mission broker log" is a person's.
- LONE_MS stays 2 min: a shorter one would free the port in a standstill, and another user of that host could take it.
- Two controllers that keep a broker on the same folder of the same host end each other's: that was so before.
- With an old broker that no list shows, the wait is as before, up to 2 min.

## mission road is short (12-25, leg short-road; not installed)

The human's yes to the shorter output of `mission road`: 12-25, through mission/reporter, "make it short": what waits on the human, what is in
work now, the last 3 done and a count for the rest; the full list with `--all`. For all missions. Its install asks again. Both cores print it from
`shared/road-short.ts`:

- The head line, the crew lines, the account wait, the end line (◎), the legend and `open, on no leg:` are as they were.
- The bar has 40 signs at most: full only when all legs are done, one sign as soon as one is. `now:` and `waits on you:` name 5 legs, then
  "and N more". The whole road has the same line.
- Then the asks in full, the legs that are now (each with what it blocks and its 3 newest open streams, more as "· … N more open streams"), the
  last 3 done by time, newest last, and one count for the other done legs and one for the next legs, with the open streams on them.
- No lanes: a leg of a branch stands flat. A long run keeps its round in the bar and the count.
- The Stop hook's mark (shared/road-mark.ts `markOf`) is made from the short road's own lines, uncut: a change of an ask, a leg in work, one of the last
  3 done or a count asks for a new road; new words on a next leg do not. After its install each lead is asked for its road once more, as the old
  marks say something else.
- `--all`, anywhere after the key, prints every leg as before. The `road` tool of a lead or doer has `all` too, in both forms of it.

What still needs the whole road gets it: the first message of a lead that takes a mission over, and the texts that send a reader to the next legs
(a doer that sets no next leg, one that holds no leg, the leg card's streams, the lead rules) name `--all`. The lead rules, agreed word for
word on 12-21 (docs/research/mediator-2/prompt-next.md), got one sentence for it: "The road counts the next legs; see them all with mission road
<p>/<s> --all." After a compaction a lead gets the
short one. test/golden-new/short-road.json holds the short form of each road that the bash CLI's cases print, made by
`scripts/golden-record-short.ts`.

## Paseo's builder is asked before a plugin goes out (12-25 and 12-26)

A plugin that does not build is left out by the daemon, which runs on with no Mission in it (12-25: 2380 tests were green on one).
- `scripts/linked-host.sh` asks the builder of the host's own server, at look and right after an install put a new server. It gets 120 s.
  One that stands still is said in its own words, as that says nothing of the plugin. An install that stops there leaves the new server's folder.
- `test/client-imports.test.ts` reads our own files for what Paseo refuses, and asks its builder where that package is on this machine.
  `MISSION_TEST_NEED_PASEO=1` makes a missing builder red, not a skip: for a build that goes to a host. Nothing sets it by itself.
- Not seen: a plugin that builds and then fails when it starts; what a package of others takes, when the builder is not there.

## A slow link is not a host that is down (12-25, leg host-open; not installed)

A command opens a link to each host it reads, 8 seconds at most, and one that took longer hid that host from every command for a minute.
Under load an open took up to 15 seconds while the host was up (found by mission/app). Now (server/host-start.ts linkWithin):

- While the controller's tunnel to a host is up and Paseo listed it online at the controller's last look, one slow open does not hide it. A
  second one within a minute, with no answer in between, does; commands side by side on one slow moment count as one. A link that is refused
  in the first 8 seconds hides it at once, as before. A later no is slow too: Paseo ends an open itself after 15 seconds, with the word that
  it has for a host that is offline.
- When Mission's own daemon did not let the command in (5 seconds), nothing is known of the host, and it is not hidden.
- A command about one mission (send, start, new, migrate, retire, doer) and a check on a host wait up to 20 seconds for that mission's
  host when its tunnel is up, and ask it also in that minute: 5 seconds to
  get into Mission's own daemon and Paseo's 15. The other hosts and the reads over all (status, road, board) keep 8.
- The longest wait with one host that hangs: road and status 8 seconds, twice in about 76 seconds at most; a send to a lead on it about 15
  seconds each time, 20 at most. A host that missed once in a command is not asked again by it: the checks of `ledger --verify` wait for it once,
  and a retire or a migrate does not wait for its terminal (the token file that stays there gets 401). The controller sees a host that went away within 45 to 60 seconds (three pings of the tunnel, or its next look); from then on
  it is as before. When Paseo knows that a host is offline, it says so at once and nobody waits.
- A host that missed the reads of a command stays unknown for that command, also when it answers a moment later. So a retire does not take a
  lead that lives there for one that is gone.

Done by one-lead: a host whose link opened but whose list of agents then failed is no proof that its lead is gone. A retire asks that host for its
own list, for its doers and reviewers as for its lead, and keeps the lead when the list fails (src/mission/lead-cmds.ts, cmdRetire).

The lines the commands print did not change: a send that did not go says that the host does not answer and then `no lead for <key>`, and ends with 1.

## First doer with a new mission (doer-reconcile, v1)

Commands agreed with the app on the leg's notes (12-24 07:48 to 07:51) and in first-doer-contract. Without `--first-doer` nothing changes: the app server of release 7 starts the doer itself after `mission new`.

- `mission new <key> "<goal>" --first-doer v1 [--doer-model <provider/model>] [--doer-effort <effort>] [--doer-mode <mode>]`, the human only. The request is on disk before the lead is dispatched, in `<ledgerDir>/<project>/.<slug>.first-doer` (`shared/first-doer.ts`), and changes only under the mission lock. Its one owner is the controller. While it is pending or blocked it takes the first doer's place: every `mission doer start` is refused, an extra one too.
- `mission doer status <key> --json` reads that record. It never starts or sends a thing. `stale` is true while a request still needs the controller and its last full look is more than 150 s old, did not reach every daemon, or no controller of v1 is known to run. Then no move is allowed. A record that does not read is an error, never `none`, and holds every start.
- `mission doer capabilities --json` gives `{"commandVersion":1,"controllerVersion":0|1}`. The controller's number comes from its own live state file (`firstDoer` in `.lead-mcp.json`); a controller that is not running, or is from before this, reads 0. A state file that does not read is "not known": it also prints 0, but it never opens the way that is only for a machine with surely no controller.

How the app detects v1: run `capabilities` for each new request and use `--first-doer v1` only when both numbers are 1. An unknown command, a failure or a 0 means the release 7 way for that new request. `mission new` refuses the flag by itself when the controller's number is not 1, before anything changes. After a `mission new --first-doer v1`, whatever its exit, never start or notify from the app: read `status`.

A lead that surely did not start takes its request along (cancelled). A lost reply keeps it pending.

The controller's side is `server/first-doer.ts`, a loop of 5 s that opens no daemon while no request is open. Under the mission lock it finds the mission's one lead (every online daemon must answer). That is the agent the record names: the mission's own commands (`new`, `start`, `adopt`) write its id there, and before the launch its label; a lead on a host is the one its token names. The labels of an agent alone prove nothing, and only the launch label lets the controller write a missing birth tag. It then writes the attempt with the doer's own id and key, sends one keyed creation to the lead's daemon and confirms the doer only from that daemon's listing: id, workspace, labels and birth tag. Then the lead gets one notice with one message id; only the notice is ever sent again.

- A lost answer stays `pending` with `launch_unknown` and is never sent again. Paseo keeps each creation by its key: only its own `failed` at the agent stage, outcome known, counts as "made none". An empty answer or an empty listing never does.
- `blocked` means surely nothing was made: `slot_full`, `permission_refused`, `account_out`, `place_unsupported` (a host whose Paseo has no keyed creation or birth tag) and `launch_refused` (refused before the call, or the daemon's final no). It waits for the human.
- `lead_unconfirmed` (pending) means that nothing was sent yet: no lead that is surely the mission's, a host that does not answer, a lead on the move. It goes on by itself.

The human's moves, all human only and under the mission lock: `mission doer retry|cancel|release <key> --request <requestId> --revision <revision> --json`. Each prints the new status, or exits 1 and changes nothing: another request, an older revision (a second click), an old look, a host that did not answer, or a doer that is listed. None of them starts or sends a thing. Offer each only when status says `canRetry`, `canCancel` or `canRelease`.

- `retry`: from `blocked` to `pending`. The controller then looks at every daemon again before it launches.
- `cancel`: only when surely nothing was made. The lead stays, the place is free.
- `release`: for a `launch_unknown` older than 90 s, when the last look found no doer and no creation that still runs. It needs `--accept-late-risk`: "The original doer could still appear. Releasing may create a duplicate if you retry." It goes to `blocked` with `released_unknown` and launches nothing. The attempt stays in the record. After it only retry is offered, not cancel, since a doer may still come, and no retry while the daemon says that creation still runs. The daemon's final "made none" opens both. A lost launch can be released in every state: beside a confirmed doer, and after a cancel or a retire, it only frees the place and the state stays. After a day a creation that never ends, or a host that is linked no more, does not stop a release.
- A released doer that comes before the retry's launch becomes the one doer, and nothing else is started. One that comes beside the retried doer is reported on the status as `late_doer`. It gets no work, the lead hears nothing more, and nothing is archived. If the lead had no notice yet, it waits until the human stops one of the two. A lost launch beside a confirmed doer is looked at in the same way until it has its end. The controller looks for a late doer for 24 h after its launch was released, however old that launch was (`endAt` on the attempt), and the word goes when that doer is gone.
- `doer_gone` (cancelled): the doer was archived before its lead heard of it.

`mission retire` ends an open request after it archived the lead and the doers, and `mission doer stop` ends one whose doer it stops. A launch that is still unknown then keeps its guard: no other doer starts until the controller knows what became of it, or the human releases it.

After a rollback to a controller without v1 nothing serves an open request. A command that knows v1 then names what frees the place in its refusal of `doer start`: `cancel` when nothing was ever sent, else `release`, then `cancel`. The older command does not read the record and holds nothing.

The controller writes `firstDoer: 1` in its state file, so v1 is on where this command and controller run.

## What the output says that is new (12-27, join-3; live since 12-27 06:17 UTC)

Before is 5b1436f5, the build that ran until then. Each row is a thing that a person sees. All other words are as before. The parts below have the details:
"Which commit a start puts the lead on", "Is a machine ready for a project", "Slice crew-door" and "Slice quiet-reporter".

New commands and new flags:

| Command | Before | Now |
|---|---|---|
| `mission ready <project> [--host <name>, here or all] [--json]` | No such command | Says for each thing a project needs on a machine: ready, missing or unknown. Names only, never a value. Exit 0 all ready, 1 something is missing, 2 something is unknown |
| `mission move <key> --part lead --to <account> --check [--json]` | No such command | Says if the lead can change its account now, and if not, one reason. It changes nothing. Without `--check`: "Moving is not available yet, only the check.", exit 2 |
| `mission start`, `new` and `migrate` with `--anyway` | Unknown flag | Goes on with a host that is not ready. Only the human may use it; an agent is refused |
| `mission-setup` | Hooks for the one usual Claude account | Hooks for each Claude account that this machine's Paseo knows, one line for each file it changes. New: `--hooks-again` puts back a hook that somebody took out, `--undo` takes back the last run |

New refusals. Only the first two rows can be passed with `--anyway`, and only by the human:

| Command | Before | Now |
|---|---|---|
| `mission start --host`, `new --host`, and a start that goes back to its host | It began, and failed late: at the first push or the first turn | It stops before anything changes, and says what the host lacks: `host <name> is not ready for <project>, so nothing was changed:` |
| `mission migrate --host` | It did not look at sign-ins, tools or the right to push | `preflight FAIL …` for each thing the host lacks. The lead stays and works on |
| `mission start`: origin and this machine both have work | The lead started on the old commit | It stops and says which commits are where. Bring them together, then start again |
| `mission start`: files that are not committed are in the way | The lead started on the old commit | It stops and names a file |
| `mission start`: another worktree has the branch, or this worktree has another mission's workspace | The lead got a branch with a number, or the wrong place | It stops and gives the command that frees it |
| `mission start`: git gives no answer, or a merge or rebase is open and origin has more | The lead started on what was there | It stops and says where to look |
| A lead, doer or reviewer starts an agent with Paseo's own `create_agent` or `paseo run` | It worked, and Mission did not know that agent | Refused. The line names Mission's way. A chat for the human, label `for=human`, may still start |
| The same agents, and the project chat, read a whole chat with `get_agent_activity` | It worked, and Paseo stood still for everybody on a long chat | Refused. The line names `paseo logs <id> --tail 20 --json` |
| A doer that has only a doer's labels (Mission did not start it, the page does not name it, nobody adopted it) | It could write when its lead had made it | It can only read. `status` and `road` say "not registered", `mission doctor` says "its lead <id> made it past mission doer start" |

Other words in commands that people know:

| Command | Before | Now |
|---|---|---|
| `mission start` | The lead got the worktree as it was, also an old commit | It takes origin's newest first and says so: `m-<slug> is at origin's <sha> now: <n> commits …`. It throws nothing away: `Commits that no other branch has are kept: refs/mission/kept/…` |
| `mission start` with work that is not at origin | Nothing | `only in <dir>, not at origin: <n> commits and <n> uncommitted files` |
| `mission start` at home, for a mission that worked on a host | The lead could land in the project's main folder | It gets a worktree here |
| `mission start` picks the machine, and one is not ready | The lead started there | `host: <name> is not ready for <project>, passed over (…)`, then the next one |
| `mission start --host` while the lead still runs | "has a lead" at once | It looks at the host first, so you read what is missing before you retire the lead |
| `mission retire` of a lead on a host | The work there was not named | `only in <dir> on host <name>, not at origin: …`, or that it could not look; the same for the own worktree of each doer there |
| `mission retire` that Paseo stops at a schedule or at the archive, from the app | The ledger said "retired", with streams parked and claims free, while the lead lived | Nothing is written before the leads and doers are archived, as the command does since 12-08. Run it again: it names the edits of a lead that the first try archived too |
| `mission retire` from the app, beside a `mission start` | With no doer there both ran at once | The start waits up to 5 s for the retire, then says that another one runs |
| `mission retire` of a lead on a host that cannot archive it, or does not answer | The ledger said "retired", and the command said that the lead was not archived | The same words, exit 1, and nothing in the ledger: claims and streams stay until a retire that knows (or `--accept-late-risk` for a machine that is gone) |
| `mission retire` and `mission migrate` | They could pause a schedule of a mission with the same name in another project | They pause only their own mission's schedules, also those aimed at the lead itself. One they are not sure of stays on |
| `mission status` and `mission board`, column CTX | 0k for Codex and for an account with a folder of its own; `-` for a doer on a host | The true number, for each agent Paseo has one for |
| `mission doctor` | Nothing about other accounts | A row `hooks    <account folder>: …` for each Claude account without Mission's hooks, with the command to run |
| `mission doer stop`, when a Paseo does not answer | Its place is kept | The same, and what to do when that machine is gone for good |
| `mission doer close` of an agent at rest that Paseo has not loaded since its start | Paseo's error, and the agent stayed | It is archived |
| `mission daemon start` in a home that is new | It failed when there was no folder for the ledgers | It makes the folder |
| `mission doer answer` for an agent that is no doer | "(no tag, no Doer: line, not made by its lead)" | "(no tag, no Doer: line)" |
| `scripts/linked-host.sh`, when the builder stood still so firmly that it had to be killed | "its builder ended with 137 and no word" | "did not say in 120 s if it builds the kit's plugin (… try again)" |

What people notice without a command:

- The project chat speaks of ordinary changes once in 30 minutes at most. A question to you, a stopped doer and a retired mission come at once.
- Leads and doers on the other Claude accounts get Mission's hooks for the first time: a goal can hold a turn open, the rules come back after a compaction, and held mail arrives.
- The folder `container/` builds and starts one image of Mission's machine. `mission fill` brings it a project's values.

## One place for claude and codex in the container (12-27, leg one-image, branch one-place; not in an image yet)

| In the container | Old | New |
|---|---|---|
| `npm config get prefix`, new home | `/usr/local`, read-only: an update of claude or codex fails | `~/.local`: the update goes into the home and is the one that runs |
| The same, a home with a node of its own | that node's folder: the update went there, and the one in `~/.local` kept running | `~/.local`: the update replaces the one that runs |
| The container's log, the first time | no word | "npm: what it installs for all goes to ~/.local from now on (~/.npmrc)" |
| The log, when it is not done | no word | "npm: it does not say where it installs, so that stays as it is", "npm: ~/.npmrc could not be written, …" or "npm: ~/.npmrc has a part in brackets, …" |

- `container/start` adds the line `prefix=${HOME}/.local` to `~/.npmrc`, only when npm itself names no prefix from any of its files or the environment. Not by `NPM_CONFIG_PREFIX`: that goes before a person's own `.npmrc`. It installs nothing.
- It fits the app's update: Paseo runs `claude update` or `codex update` of the one on its PATH, and the app then reads the version of that one. When npm put the update elsewhere, the version is the old one and the app says "Version unchanged".
- `container/launch` is in the image as claude and codex, in `/usr/local/lib/mission-first`, the first folder on the PATH. It starts the home's when that is there and can run, else the image's, both by `mission-values`: an update does not lose the projects' values. A person's own file in `~/.local/bin` that calls the same name gets the image's the second time (`MISSION_LAUNCHED_<name>` in the environment; the agents below it get the image's too, with the values). What npm installed needs no such word, so the agents that it starts are the home's.
- A home on another path (`INNER`): the same, as `container/run` gives HOME and the PATH for it. A home that starts by an old `~/start-worker` with a PATH of its own: the npm line holds there too, but the launchers count only when that PATH has their folder first. Without it all is as before: the home's claude and codex get no values, the image's do. The same for a shell that sets its own PATH and for a call by the full path.
- It comes with a new image. Tried on 12-27 on the machine of a linked host, in two containers of the image that is there with these files mounted over its own, with made-up homes and a made-up value: `claude update` (2.1.355 to 2.1.358) and `codex update` (0.177.4 to 0.180.0) replace the ones that run, there is one copy, their programs have the value, and a second start runs them. With the old start the same `claude update` said "Successfully updated" and 2.1.355 kept running. In a home with claude in it `claude update` can warn of two installations at one path; it goes on. Not tried: a build, and an update from the app.

## Secrets for a container (12-27, leg host-fill; the command is live on smith since 12-27 22:01 UTC, no real value goes yet)

New output, none of it in the bash CLI. The command is live with `fbb524e1`; its name still waits for the human's word (ask-fill), and a real value goes only after a yes of its own (below).

- `mission fill <project> --host <name> [--check|--forget]`: a line for each name with its state (there, may be there, would go, not allowed, marked production, no value at its place, not Mission's, pending). Exit 0: all that the list asks for is there; 1: not so. It sends names only; the values go from `container/send` beside the human's folder to `container/receive` on the machine of the container (container/README.md).
- `mission ready` on a host whose entry in the config has `"fill"`: rows `fill sender` and `key <name>`, and the env values and secrets go by the sender's word. When the human's table does not give that machine to the project, `start`, `new` and `migrate` stop, also with `--anyway`. Other hosts: as before, but for a list with the new field `keys`.
- A fill that did not go through stands as a pin in the project chat, until one does.

Decided by the lead (evidence folder, host-fill-plan-v3.md): no container for two projects; nothing fills by itself; the image's id is in the human's table; the table ends access, no date does. Before the first real value: a yes of the human, and on a machine with swap, dumps or a crash kernel either root work there or the word `disk-ok` in the table.

## Words for a project chat and a doer (12-27, leg role-defaults; live on smith since 12-27 22:01 UTC)

Four new words in the config (README has them; one reader for both cores, `shared/role-defaults.ts`). Each is a text; none: as before.

- `reporter` (provider/model) and `reporterMode`: a new project chat. None: the lead's.
- `doerThinking` and `doerMode`: a new doer, also the first one that comes with `mission new`. None: the lead's effort, and the first of `doerModes`.

Without them every lead, doer and reviewer starts as before; one start of a project chat does not (the last row). A value given with the command goes first. What runs is not changed. The reviewer keeps its own word. The words are for the kind of account they were written for: when the start lands on another kind, or on one that cannot be read, they are left and it is said. A fallback keeps its own defaults.

| Where | Old | New |
|---|---|---|
| `.lead-mcp.json`, the controller's state file | no `roleDefaults` | `"roleDefaults": ["reporter", "reporterMode", "doerThinking", "doerMode"]`; the app opens these fields by it |
| stderr of `mission doer start`, `doerMode` above the cap | nothing (no such word) | "mission: the config's doerMode <mode> is above the doer cap (<modes>): not used" |
| stderr of `mission doer start`, on another kind of account | nothing | "mission: the config's doerThinking and doerMode are for accounts of the same kind as claude; codex, where the doer starts, is not known to be one: not used" |
| stderr of a start of the project chat, when a rotation picks another kind | nothing | "mission: the config's reporter and reporterMode are for accounts of the same kind as claude; codex-b, picked for this chat, is not known to be one: it starts by the lead's words, on <the account it starts on>" |
| The first doer's line in the ledger, and the controller's log | "… : asked by the human with the mission" | the same; when a word is not used, "; the config's … not used" after it |
| A project chat started on a linked host, **with none of the four words** (a change of behaviour) | effort by `thinking` | effort by `reporterThinking`, as at home |

A rotation of Claude accounts with no strategy never starts a Codex project chat: it goes by the lead's words. The app shows no shared choice there.

## A doer on Pi, in a box (12-28, leg pi-doer, branch pi-doer; not installed)

DeepSeek V4.1 Flash writes code as a doer, through Pi. It takes no other place: leads, project chats and reviewers stay on Opus or Astra (the human, 12-28).

**The config word.** `"doerOnly": { "pi": { "models": ["opencode-go/deepseek-v4.1-flash", "vercel-ai-gateway/deepseek/deepseek-v4.1-flash"], "effort": "high", "read": ["<folder of node and bun>"], "path": "<PATH in the box>" } }`
- A provider in it starts a doer only, and only with `--model pi/<model>`, at that one effort, with no mode. `read` and `path` are for its box and can be left out.
- A config that names it as lead, doer, reporter, reviewer or in the rotation does not read: `"<word>" names pi, and pi is for doers only, named at each start (doerOnly)`.
- With no such word all is as before, and Pi is a provider like any other.

**The entry in Paseo's own config** (Mission's Paseo only; a config reload is enough), under `agents.providers.pi`: `enabled`; `command`: node, Pi's `cli.js`, `--no-extensions --extension <this repo>/server/pi-guard.ts --no-skills --no-prompt-templates --no-approve`; `env`: `PI_CODING_AGENT_DIR` (a folder with no key in it), `PI_OFFLINE=1` and `MISSION_PI_KEYS` (the file that key.py writes). Pi 1.12.0 was tried, in Paseo 0.22.3.

**The box** (server/doer-box.ts, bubblewrap). Pi has no limits of its own, so the guard (server/pi-guard.ts), the one extension it loads, runs bash, read, edit and write in one. Only the worktree and what git needs can be written; the rest of the home is not there; there is no network, and /tmp is its own. A push, a command with `outside: <why>` and a write elsewhere ask the lead, who answers with `mission doer answer`: allow is Yes to the guard's own yes/no question and to nothing else.
- Without the guard Pi has no key and no model. The guard puts "in Mission's box" in the name of each model, and Mission asks Paseo for that name before a start: a Pi without its guard starts no doer.
- git in the box (server/doer-git.ts). The doer has a lasting git folder of its own (its layer) in the place of the repository's, whose objects borrow from the real ones: what it changes of branches, tags, config, hooks, stash and the list of worktrees it changes for itself alone, whatever git command it runs. Real for it are only the worktree and that worktree's own git folder (its HEAD and index).
  - After each command one step takes over, outside, what is meant to come out: the new objects, and the one branch that the worktree is on. A box gives them as one pack; git outside reads it with `--strict`. A new branch comes out once the doer is on it. A detached HEAD: the objects only. The branch moves only from the value that the command began with: a move outside in the meantime stays, and the doer is told. So it is for a branch that another worktree is on, and for a rewrite of a branch that Mission does not know as the doer's alone: that one takes only what comes on top. Known as its own are the branch it began on and each that git outside took from it, as long as it is there and nothing was cut. When somebody puts the worktree on another branch during a step, neither branch moves.
  - It goes one way each, nothing is joined. Before each command, and after one that left something else, the layer's branches, tags, notes and remotes become exactly those outside, and so do config and hooks. What the doer had there and is in nothing else is kept in the layer as `refs/mission/kept/<time>-<random>-<n>`, and the doer reads that name. Its stash is its own: not taken from outside, never touched.
  - Its branch is deleted outside: the command does not run, the doer reads it, and stands on the last commit with no branch.
  - One command of a worktree at a time, from before it to the end of its step, whichever session asks; another waits for 60 seconds and then says why it did not run.
  - One step takes at most 256 MB and 200,000 objects, else nothing, and says so. A session that was cut between a command and its step does the step at its next start, by what was seen before that command, and before anything is taken in. The first command of each session names all that is kept. As long as a step cannot be done, nothing is taken in. A session that was cut while the layer was made as outside makes it again first; nothing comes out and no command runs before that. After such a cut nobody knows who made or deleted a branch meanwhile, so the doer owns less then: no branch is its to rewrite after a cut import, and one that was cut in its making is as if somebody else had made it, or stays away.
  - Commands run one after the other; read, edit and write wait for none.
  - The layer lies in `~/.local/state/mission/doer-git` (`XDG_STATE_HOME`), which no box shows, and lasts as long as the worktree: a file `mission-layer` in the worktree's own git folder names it. Nothing removes a layer by itself: a person does (`pi.sh look` names them, `pi.sh remove` takes those whose repository says itself that it has no such worktree). For that each says which worktree it is of (`of`) and which repository that was (`repository`: the inode of its git folder and when that was made).
  - A check gets a layer that is thrown away: nothing that git does in it stays.
  - It is a plain folder. An overlay (bubblewrap's `--overlay`) did the same work, but the end of each box waited until the whole disk was written: 0.4 s in the median and 17.6 s once. Now 5 ms before a command, 41 ms for the box, 65 to 72 ms for the step (medians of 21, 594 branches and tags, a shared machine, so rough).
- Hooks that lie in the worktree (`core.hooksPath`) can be read in the box, not written: one that the doer writes would run outside with the lead's next commit. A folder of that name that is not there yet is made, empty.
- Pi keeps the whole of a long output in a file: the guard moves it into the box's /tmp and names it so. `TMPDIR` of Pi itself stays outside every box, as Pi's loader keeps the guard's compiled code there.
- The box's /tmp goes at the end of the session, and when a tool still runs then, with that tool. A session that is opened again gets a new one.
- `outside` of the bash tool filled in with a word for nothing (none, null, no, n/a, false, -, undefined, blanks; the whole word, any case) counts as left out: the command runs in the box and nobody is asked. A push still asks. DeepSeek did that in 4 of 32 paid runs, once for 28 commands (12-28).
- A config that does not read holds back no other agent. What it says of doers counts all the same, with what was said before: Pi stays closed to everyone else. A config that is gone, or has a fault, forgets nothing; only one that is there and reads takes a provider off.

**Who gets in, with or without Mission's plugin in that Paseo** (server/pi-mission.ts). The plugin is off in Mission's Paseo, so the guard asks by itself:
- An agent of Paseo's own (`--no-session`: a title, the name of a branch) does not start. Paseo picks for a title Haiku, GPT mini, MiniMax or Nemotron first and the model of the chat last, each after the one before failed (read in 0.22.3), so a no of the guard takes no title from another provider. Only a `metadataGeneration.providers` in Paseo's config that names pi would ask it first.
- A session starts only for an agent that Mission started on pi: its place (`runs` in the file of the places) or the request of a first doer names it, and both are written before Paseo makes the agent. The id comes from Paseo's environment. With no id, or when a list or the ledger does not read, it does not start.
- A doer whose place was given back opens to be read: no key, no tool, no word to its model. One that is stopped while it runs gets no new turn.
- The mission tools of a doer (road, leg, open, log, close, note, rules) come from the guard when the plugin does not bring them: one `mission mcp` of the guard's own release (`dist/mission`), outside the box, as that agent, with a clean environment (no key, not the name of their file), from the folder /. It ends with the session.
- It tells Mission `MISSION_DOER_BOX=pi`: the checks of that call run in the box. The word only adds the box. With no word and before the line of the start is in the ledger, the place says it.
- The guard cuts keys out of what a provider says of a failed call: the keys themselves, and words of the form oc_sk_, vck_, sk-, sk_.

**The line of its start** (`decided: doer <id> start: model pi/..., mode none`) is in the ledger before Paseo is asked for the doer, for the human's first doer too: it says for good that its checks run in a box. When no doer came: `decided: doer <id> stop: its start made no doer`. When it is there after all, the line of its start comes once more, as it was, once Paseo lists it. For one that Paseo made and that is gone since, neither.

**The checks of its streams** run in the same kind of box, whoever asks for them later (shared/boxed-check.ts goes by the ledger: the line of its start says `mode none`). When no box can be made the check does not run, no result is written, and the line says what the lead can do. It never runs outside by itself.

**What goes wrong at the route.** At Go's limit (429) and for a workspace with no OpenCode Go (403) there is one request, and the doer goes to "error" with the provider's words. Mission does not change the route: the lead starts another doer and names the other model.

**New lines.** `pi is for doers only (config doerOnly): no <role> runs there` · `pi is for doers only, and only when it is named: give --model pi/<model>` · `pi runs only <models>, not <model>` · `a doer on pi runs at effort high only, not <level>` · `pi has no modes: leave --mode out` · `<model> does not start here: its guard or its key is missing (Paseo lists ...). No doer was started` · `doer <id> runs on pi, which has one effort and no modes: nothing of it can be set. Stop it and start another` · `pi starts only on this machine for now: ...` · `the box for this check cannot be made here (<why>): not run, and it does not run outside by itself. ...` · `mode none` in the line of a start. The line of a check that is not run names `mission log` while the stream is open, else `mission open`, both with `(and --baseline-ok "<why>" when it passes already)`. The plugin's socket speaks version 9 (it says whether the daemon that has the workspace starts an agent once).
To the doer, under the output of its command: `Mission: what git did here is not outside yet: <why>` · `Mission: what you had on <name> is not outside. It is kept here as refs/mission/kept/<time>-<random>-<n>: go on from it with git switch -c <new name> refs/mission/kept/<time>-<random>-<n>` · `Mission: there is no branch <name> outside any more, and it stays so. You are on its last commit, <sha>, and on no branch: go on with git switch -c <new name>`, and under it `This command did not run.` · `Mission: somebody moved <name> outside, to <sha>. It stays there` · `Mission: another worktree is on <name>, so it stays there as it is` · `Mission does not know <name> as yours alone, so it takes only commits that come after its last one` · `Mission: git outside did not take <name>: <why>` · `Mission: another session works in this worktree, and its command has not ended for 60 seconds. This command did not run: run it again when that one is done`. `Mission: kept here from before: refs/mission/kept/..., refs/mission/kept/...`, with the first command of a session · `mission guard: the session ended, so this command did not run`. In the text of its bash tool: `Of what git changes there, only the commits on your branch go outside. At each command the other branches, the tags and the config are again as they are outside; your stash stays.`
From the start of a doer: `an earlier start of a doer of <key> is not finished (<id>, on pi|another provider): run that start again, or give its place back: mission doer stop <key> --id <id>` · `the Paseo of this machine cannot promise to start a doer only once: update it`.
From the guard: `mission guard: no doer` · `mission guard: no doer: Paseo names no agent` · `mission guard: no doer: Mission did not start this agent here` · `mission guard: no doer that is known: <why>`. For a check of an agent when a list does not read: `<why>: so nobody knows whether this check belongs in a box, not run`.

**Open.**
- **What a lead runs in that worktree is the doer's code, and it runs outside the box:** tests, a build, a script, git in a repository that the doer made in there. Read the diff first.
- Two agents whose ids begin with the same seven signs: a check of the one may run in the box of the other. It is on the safe side.
- The worktree's own git folder is real: the doer can damage its HEAD, its index and a rebase in there. Its own branch it can move to any commit, also behind one of the lead's that it has seen. The old commit is then in git's reflog of the repository (`git reflog show <branch>`, the entry before `from the doer's box`; tried). Not in a bare repository, nor with `core.logAllRefUpdates` off: git writes no such log there (tried).
- A person who puts the worktree on another branch in the milliseconds between the step's last look and its write: the branch it was on still moves to the doer's commit. No other branch moves, and nothing of the person's is lost.
- A session that is cut right after its branch was found deleted outside, before the doer could read it: the next one finds itself on no branch, and nothing tells why. The commits are there, and the kept names are said.
- A permission that the doer changes on a file of its own copy of config or hooks (`chmod`) stays until one of them changes outside. It counts in its box only.
- Tags, a second branch and the config of the doer last for one command; the commits of the first two are kept. What must come out goes on the branch it is on. `git worktree add`, `git fetch` and `git config` of the doer are of no use for the next command.
- For the moment between a command and its step the index can name objects that are not outside yet. When the step takes nothing (too much, or an object that git refuses, such as a commit of a history cut by a fetch with a depth), that lasts until a later one does: a `git gc` outside can fail on that worktree until then.
- Layers stay until a person removes them, some tens of kB each and what the doer never brought out.
- What the doer keeps (its stash, the kept refs) borrows objects from the repository. When the commit it was made on is in no branch outside any more and somebody runs `git gc --prune=now` there, it can be lost. Git's own clean-up waits two weeks.
- Many branches that go away outside at once make the next command slow: 200 of 10,000 took 3.6 s (Astra, on made-up refs).
- The box sets no limit on memory, processes or disk.
- Many boxes that start at once wait for each other: the kernel has one lock for all mounts. With up to 7 at once no start took over 0.6 s, with 32 one took up to
  3 s (one machine, rough). A check whose box does not start in 10 s is not run and says so; nothing goes outside by it. This is the likely cause of one red run of a box test on 12-28, not a proven one.
- The box works only in the top folder of a worktree, and not in a repository that keeps its branches in a reftable. Pi that is killed leaves its folder mission-box-... in the temporary folder.
- A linked host: refused for now, also when the lead's workspace is on another host.
- The box works in a git worktree only, and not with `extensions.worktreeConfig`. The repo's git config can be read in it: a login in a remote's address would be seen.
- Mission's config knows a provider for doers only by its exact name. One of another name that extends pi is not in the word, so the config does not hold it back.
- A profile that a person writes with `"extends": "pi"` and a `command` of its own starts Pi without the kit's guard: no box, no list of models, no check of who started it.
- A process left in the background ends with its command.
- The usage view shows nothing for it: Go has no reading that Mission asks for.

## A person moves one agent to another account (12-28, leg move-account, branch move-account; not installed)

The human's yes: 12-28 07:56 UTC. The contract is `docs/research/move-account.md`; here is only what a person or an agent sees that is new.
`--check` keeps its words, codes and fields, and `agentId`, `canWait`, `requestId` and `until` are added.
`agentId` (the full id of the agent that was looked at, or null) was asked for by mission/app after that yes, whose words are "Q59 move an agent to another account: A, build the
new mission move words." So it is a new field in the output of `--check`, which is live today without it. It goes live only with the human's yes to the install of move-account; the
lead names it in that question.

| Command | Before | Now |
|---|---|---|
| `mission move <key> --part lead\|doer\|doer-2..5 --to <account> --check-id <id> [--json]` | "Moving is not available yet, only the check.", exit 2 | Saves what the person agreed to and says how it stands. It sends nothing itself: the controller does |
| `mission move <key> --status <request> [--json]` | The same | How a saved move stands. It only reads the file |
| `--status`, `--check` and a tap, when a saved move on the machine does not read (`--status`: the one that is asked for) | – | "A saved move could not be read: .account-move-<id>.json. Nobody can move a chat on this machine until that file is right.", code `unreadable`, exit 0. The rotation, `start`, `migrate` and `retire` pass over such a file: they go on, also with that chat |
| `mission move … --part doer --check` | Refused for each doer | Checks that doer, with the three rows of a lead |
| Each of the three, `--check` too, from an agent, a sender, a far caller, a tool, or a script with no terminal that does not say MISSION_HUMAN=1 | `--check` answered them; the rest had the same line as a person | "Only a person can move an account.", exit 2. Wrong words have their usage line first, as before, for anybody |
| `mission start`, `migrate`, `retire` with a move that did not start | – | The move is taken back, code `ended`; the command goes on |
| The same three while the move may be on its way | – | "<key>: its <part> is on its way from account <from> to <to>. No <word> now; nothing was changed. How it stands: mission move <key> --status <id>". `retire` goes on when nobody knows where the chat is |

- The controller looks every 10 s while a move is open (`server/move-keeper.ts`). The whole check runs again, with no lock held; then all that can change since is asked once more in one step of
  4 seconds at most, under the mission's lock, and one switch goes out, with one message:
  "A person moved this chat from account <from> to <to>. Your context is a handoff of your last turns. Call the Mission tool road, then say in one line what you go on with."
  `moved` is said only on the four proofs of the contract. A lost answer is never sent again.
- While a move is open, the keepers leave that agent (`server/move-holds.ts`): no rotation, no doer recovery, no compaction, and held notes wait. While one is on its
  way, or its switch may still stand in Paseo's queue, they start no switch on that Paseo.
- Doer recovery keeps to the 6 hours now as the rotation of leads does: a doer that a person moved stays where it was put, unless a turn fails there.
- Refused with `model`, `effort`, `mode` or `models`: the new account does not have the chat's model, effort or permission mode, or its models could not be read; with `no_model`, also by `--check`: the chat's own model is not known. `settings`: the chat is on the new account, but not with the model, effort and permission that it had.
- That look takes from the app's list only which login each account is (up to 70 minutes old, as the page may be closed), and refuses when it is not the two that the person
  agreed to. The room it asks the machine of the chat for, by an agent open on the new account: the same answer names the login there now, so a profile that somebody signed into
  another login since is refused too (one signed in within the last minute may be missed: Paseo keeps the name for so long). With no such answer the move waits, "Waiting for the
  machine of this chat to answer.", and is taken back after the hour. So an account on which no agent is open any more gets no move.
- Not tried with real logins: the keeper ran against a real Paseo 0.22.3 with made-up accounts, and two things were stand-ins there. The check before the move with its reading of the
  room (it needs two real logins with room), and the sight of the Mission tool call in the timeline (Paseo gives no tool name for a made-up agent). Both have unit tests only: the first real move has to show them.
- The files are `.account-move-<id>.json` in the folder of the ledgers. They hold names of accounts and hashes of logins, and go 30 days after the end, but for the last one of each agent. No text of such a file is ever shown: each is made from its state and code.
- Open: a controller with neither rotation nor a Codex watch in its config never tries a login, so on such a machine `--check` always says "The controller has no recent successful login check." (`probe`) and no chat can be moved there. Smith's controller has the rotation.
- An older release does not know them: its rotation may move the agent again. End or wait for open moves before a way back.

## Work goes on by itself when a stated usage limit ends (12-31, branch m-mediator-2-limit-resume; not installed)

Seen live on 12-31: a doer and a reviewer stopped at 01:38 on a limit that ended at 03:40, and nobody told them to go on. Their lead got the same recovery message three times from 01:44 to 01:53.

- Paseo closes an agent after an idle hour. It keeps the error of its last turn. The keeper of the accounts looked at no closed doer, and at no reviewer at all.
- Now both are told once for each end (`resting`, `checking` in `server/doer-heal.ts`), also when Paseo closed the lead too. A closed doer and a reviewer are never moved.
- No ledger line says which leg a reviewer checks. So it goes on only when a leg that waited for a check at its stop waits still, and none of those was cut.
- The three messages were one for each leg, as each leg has a clock of its own. Three minutes after a stated end the lead hears one word for all legs of the doer (`waitsUntil` in `server/review-watch.ts`).
- Before that end the lead hears once, in one word for all legs (`early` there), of what it can act on alone: a commit that is ready for a check, or a blocker or question of the doer. The same ready line or the same blocker does not wake it again, also not after a restart. The same commit is a new return when any other leg line came between: the order to ship it, "shipping", a send-back.
- Only a leg line of the lead after a return answers it: then no word comes, also not after the end. A note does not, so a return on which the lead wrote only notes gives one word (on 12-31 that would have been one, at 01:44). A blocker is answered by a leg line or a note of the lead, but not by a "human:" note.
- A reviewer in a mode outside `doerModes` is not told to go on. Its lead hears it once, after the end, with the mode (`missedDoers` in `server/doer-heal.ts`). A lead that Paseo closed hears it when it is open again.
- A blocker is a note of the leg's own doer that begins with "blocked", "blocker", "question", "missing" or "need", also after "found:". A blocker that stands only in the chat of the doer is not seen. A "dead end" is a finding, not a blocker.
- The wait is silent for the rest only when the end is at most 5 hours after the stop (`NEAR_MS`). A later one, as of a weekly limit, is told once at the stop with the end in the text, so that the lead can ask for another builder. The word after the end comes too.
- A leg that the lead heard of before is looked at for this every 10 minutes. So a late stop or blocker on it can be told up to 10 minutes late.

## A doer stopped by OpenCode Go's limit gets the same help (12-31, branch m-mediator-2-go-limit; not installed)

Seen live on 12-30 at 09:56: three doers on Pi stopped on "429: {…GoUsageLimitError… (weekly, resets in 4d 14h)…}". Mission did not know the text, so no lead heard an end from it and no doer would go on.

- `GO_LIMIT` in `src/mission/accounts.ts` reads that text. A text with an end that does not read whole is no limit there: nothing is guessed.
- The end is the time of the stop, plus the time in the text, plus one of its smallest unit. The text drops the rest: on 12-30 it was 3 minutes short of Monday 00:00 UTC. So the end is up to one such unit late (an hour for "4d 14h", a day for "4d"), never early.
- The time of the stop is the error row of the agent's timeline. One place decides which row that is: `server/go-stop.ts`, for the watch of a leg, the memory of the accounts and the word to go on. When none shows for 5 minutes (`LOOK_MS`), it is the agent's last change.
- A row is of this stop only when it has the words of the agent's last error, when no turn came after it, and when it is no older than the last change by more than the smallest unit of the text (an hour for "4d 14h"). So a title set more than an hour after a stop that Mission did not see yet makes the end late by that time, never early.
- One stop gives one far word. Its end is kept in `stops` of `.review-wakes.json`, and for the word to go on in `stops` of `.account-memory.json`. It stays, whatever a later look reads, also over a restart. An older controller reads those files and drops `stops`.
- A stop is the same when the last message and the error text are the same, no newer row with that text shows, and no turn came after it. Paseo does not count the messages of agents as last message, so the timeline is what tells two stops with the same words apart.
- The receipt of a word to go on keeps the words of the stop (`said`). The same words get a second one only when a turn failed after the first one.
- With no rotation in the config a doer on Go is not told to go on. Its lead still hears the end.
- Then the rules above hold: the lead hears a far end once at the stop, and the doer goes on once after it, if a leg still names it.
- The same limit read again after a second stop can differ by up to one of the smallest unit. The lead hears it as the same end.
- Pi has no modes and is in no rotation. Only a provider in `doerOnly` is told to go on so, and only on this text (`goStop` in `server/doer-heal.ts`). It is never moved.
- A second doer on the same provider that states a later end holds the first one back until then.

## Doers report, and silence wakes the lead, then the manager (12-31, branch m-mediator-2-goal-loop; not installed)

The human's word of 12-31: on 12-30 both doers of a project stopped at 09:58, and no builder ran for 14.5 hours. `server/goal-loop.ts` looks for silence. `server/mediator.ts` calls it in each look, with the mediator on. It has no stop hook and asks no agent.

- **A report** is `mission note <key> <leg> "report: proven …; goal line …; next …; in the way …"`. It goes to the lead while the doer's turn runs, once, 30 to 90 seconds after it was written. Paseo tells of the end of a turn, so a report whose turn ended is not given. A lead whose turn runs gets the reports together when it rests.
- **Nobody works** and work is ready or taken: the lead hears it 15 minutes after the last move or line of a doer, the manager 30 minutes after it, once each. When a doer or a reviewer stopped later than that, both times start at its stop. A move: a leg is taken, ready for check, returned or done, or a stream closes with a passed check. After 2 hours with no report and no move, short turns keep the manager out no longer.
- **A lead that can not hear** (an error, a usage limit, an open question, not listed, listed twice, a start or move that holds its lock, a send that Paseo did not take): nothing counts as told, and it is tried again each minute. At 30 minutes the manager hears it once, with that reason. Then the lead is tried each 10 minutes. A lead counts as not listed only when each look of 5 minutes missed it. A lead on a limit that ends within 5 hours: silent until 5 minutes after that end. A closed chat can hear: Paseo closes each chat that rests for an hour and opens it for a message.
- **A doer works** and writes nothing for 15 minutes: the lead hears it once, the manager never. That word does not count for work that stands still: when this doer stops, the lead has 15 minutes and the manager 30 from there. An agent that changed nothing for 5 minutes sits in one long command and can not write, so nobody is asked.
- **Silent:** the mission is retired; an ask blocks all ready work; a leg `hold` or `hold-<why>` is ask; all doers wait for a stated limit end at most 5 hours away; an agent works or worked in the last 5 minutes; the host of a doer or of the lead does not answer (one log line each time it goes away).
- **A background job** with no turn and no report for 2 hours is no work any more: the lead hears it, 15 minutes later the manager, with the name of its agent.
- **Counts as told:** each word of `server/review-watch.ts` to the lead (a return, a blocker, a ready mark, a far limit) that Paseo took or that the chat has. The lead gets no goal check beside it in that silence. The manager still hears it.
- **The goal line** of a leg is "goal line 2" in its text or in a note on it; the newest counts. The number is the item under "Done when" of the mission page. The wake has its words when the lead's checkout is on this machine, else the number alone.
- **An older silence is told to nobody.** The first start keeps its time in `.goal-loop.json`. A silence or a report from before it counts as told. A doer that worked then is silent from that start on. So an install wakes nobody for what stood still before. A state file that does not read is a first start.
- **A restart sends nothing twice:** the id of a send is kept before the send. It counts as told when Paseo took it. A send with no answer goes again with the same id and words for 10 minutes. Then the chat is asked: when it does not have it, nobody was told, and the next look decides again.
- **Cost:** the list of agents is read when a time limit is reached, a report waits or a send is open. When all were told it is not read. The list that the review watch read in the same look is used too.
- When a manager hears that work stands still, its ordinary update waits (30 minutes, one minute for an ask).
- **Known limits:** a project with no manager is looked at each 10 minutes, and the log says it once. An agent whose turn never ends counts as at work. Each host that is away makes a mission with no listed lead silent, as nobody knows where that lead is. A stop that no look saw, after a turn with no message to the agent, counts from the stop before it.

## A wake of a lead says something new (12-28, order 84 B, branch wake-repeats; not installed)

Seen live on 12-28: "Mission recovery: read your road" woke a lead at rest three times in 8 minutes with nothing to recover: for its own leg line, again as the send got no answer though it had arrived, and once more after a restart of the controller.

- The rule of the watch: in doubt one wake too many, never none.
- A line that the lead of the mission wrote itself wakes it no more, nor does the end of a leg by it that another one waited for, a doer it stopped, or a correction of the human that it wrote down. Known by the writer in the ledger ("by").
- A wake on a leg is about its line and the lines of what it waits on. What another one wrote on a leg that is waited on is news when it came after the lead's own line, each time it does; from before that line the lead knew it. A cut leg waits on nothing: the word to stop is about its own line only.
- On a leg whose last line is the lead's: its doer that works on after that line and then rests, or goes, wakes the lead once. A doer that one look does not list is looked for again 10 minutes later: missing then too, it is gone, and the lead hears it once. A doer at rest there is looked at every 10 minutes. That it worked is seen at a look, or by the time of the last message to it; its
  last change alone does not say so (a new title or a human who opens its chat makes one too).
- All else is as it was: returned work ("ready for check"), a doer that rests or goes on its own line, a line of the human, a cut leg (its doer hears it).
- A send with no answer: the chat (and the queue) is asked for its message id. There: sent. Not there: again after 30 minutes, under a new id; the word to a doer to stop, after 5. An error of the send counts as no answer, whatever it says.
- What was sent is in `.review-wakes.json` beside the ledgers: for each leg a mark of its line, no words. It is written before the send; a write that fails is tried again at the next look. A damaged entry in it is dropped and the rest holds. A controller that finds none (the first start of this version, a damaged file) takes each line from before its start as told; the
  doer of such a leg that works on and rests, or goes, still wakes the lead. An older controller does not read the file and wakes as it did.
- Why the same message id did not stop the second one: the id was made of all legs of that wake, so one more leg made another id. That is the likely cause, read in the code; the log does not show the ids.
- The first new line of a lead that takes over a parked mission: the lines of the lead before it count as another writer's.
- Both words of the watch, the recovery and the one to stop, name "mission" as their sender (they named none, so they looked like the human's). A send through `server/many-port.ts` to an agent on another daemon names the sender's own daemon too.
- Open, from Astra's review of 60ca48a6 (12-28):
  - two ids of one mission with the same first 7 signs: the doer's line counts as the lead's;
  - the clock set back by more than the time since the controller's start: a line written then counts as one from before it. A line in the second of the first start counts as after it;
  - a ledger written again by hand in place, not shorter: the watch goes on with what it read before;
  - two controllers at once on one folder each send (an install stops the old one first);
  - two corrections of the human on one leg within one second are one line for it;
  - a doer's `updatedAt` changes for a new title too, and at the first look after the lead's line that counts as work: one wake too many;
  - an agent that kept its id and was given to another mission still counts as this one's doer;
  - a project chat that is started in its project's folder gets the rules in its first message and as system text; so may a lead there and one that falls back on a host. By the code cea3e7ba does the same; not tried;
  - a send that is asked for again goes up to 5 minutes after its 5 or 30 minutes;
  - a restart within the ten minutes that a doer is missing begins them again;
  - a pending entry in the file with a wrong mission key is asked for by nobody, and holds the wake of its leg up;
  - a send between two daemons of one machine, or from the second one to a host, goes without its sender's daemon id (before this version it named no sender at all);
  - legs of a ledger that is gone stay in the file.
- Open, for the step with the record of decisions: Mission's other own texts that name no sender: `crew-see.ts`, `doer-heal.ts`, `first-doer.ts`, `interrupt.ts`, `rotation.ts` and `mediator.ts`, all in `server/`. `/compact` and the heartbeat stay as they are.

## The default model is Opus 5.6 (12-28; the human's word of 12-24: all on Opus 5.5 to Opus 5.6)

- With no "lead" in the config a lead, a project chat and a doer start on `claude/claude-opus-5-6` (was 5-5), in `mission new`, `start`, `reporter` and `doer start`. A config that names a model keeps it; effort and mode stay as they were.
- The recorded output of the bash CLI in `test/golden` has the new name in four cases; nothing else in it changed.
- Open: the app shows its own default (`app/src/paseo/roles.server.ts`), still 5-5. `scripts/measure-context.ts` has no price for 5-6, so it counts those calls as unpriced.

## One word of the human counts once (12-28, leg trust-chain, branch trust-chain; not installed)

The human, 12-28 03:53 UTC: "send in the system instruction that the doer must honor the project's communication just as the same as human". Built of it so far, words and senders only; Mission checks nothing by them yet:

- `mission rules` for a lead and for a project chat, and the first words of a doer and a reviewer, hold the same text on a decision of the human (`shared/decisions.ts`), then the lines of their own part. The lead's agreed text (`docs/research/mediator-2/prompt-next.md`) has it too. An agent that runs keeps its old words until its rules are printed again.
- The project manager helps to unblock questions (the human, 12-28 about 04:50 UTC): it answers what the human's words, the ledgers and the code settle, and brings the human the rest. Its own answers go with `--ask`, and that message still begins with "Question from the reporter", as today; other words there need the human's yes.
- Three sends that named no sender name one now, so Paseo shows them as an agent's message and not as the human's: a verdict (the reviewer), a far lead's `mission send` (that lead, with the server id of its host), and the news to a project chat ("mission", as no agent sends it). The text of each message is as before. A Paseo too old for a sender gets the message with none.
- Still with no sender, known by their first line: what the account keeper, the mediator (`Mailbox:`), the doer keeper and the first doer's notice send, a send of a plain process on a host (`From <name> on host <host>:`), and a far lead's send through the plugin's own core (`server/core/lead-cmds.ts`), which does not know the id of that host.

The rest (the record of a decision, the check of a relayed word, once) waits for the human's yes to its texts.

## An account that was read full stays full until its reset (12-28, order 61)

Seen live on 12-28 at 00:06 UTC: claude read 98 % of its week, then gave no reading (no open agent). "Nothing read" counted as "not out", and the rotation moved a lead there one second later.

- Kept: the windows of an account's last reading at `switchAt` or more, with their own reset times, by host and account, in `.account-memory.json` ("full"; an older controller ignores and drops it). The rules are in `shared/full-window.ts`.
- They count only where this look read nothing newer: for leads, doers, new leads (`mission new`, `start`), the first doer of a mission and the Codex watch. A model's own window counts for that model only. An app reading that is older than the kept one does not count.
- A reading with an error, or one that gives no used percent, is no reading. While the profiles of a host do not read, it is open whose login a reading is of: it ends nothing and starts nothing.
- The log, once by each controller: "accounts: claude on <host> takes no lead until <time>: weekly was at 98 % when it was last read, and nothing newer reads. So <id> (<project>/<mission>) stays on claude-b".
- Open: the same login under another name or on another host. The app writes that to `account-logins.json`; the controller does not read it. Each name and host keeps its own last reading. (Two names with one long-term token do share the app's reading of it.)
- Open: a profile that is signed in with another login keeps the old one's full window until its next reading, and 50 minutes longer when that one has another reset time (below).
- A reading of the wrong account (12-28, order 66). Seen live at 02:32 UTC: a lead had just left claude, and claude read the week and the five hours of the account that the lead went to, beside its own week of Fable.
  Cause, shown on Paseo's own registry of 0.21.1 and 0.22.3 (`plugins/usage-sources`, `observedReports`): what an agent reads as it works is written over the reading of the account that it was last listed on, with no
  look whether it still runs there. The next list of the host puts the agent right, the next fetch the reading. For Claude that comes 15 minutes after the last one, and the wrong reading stays 30 more while
  the usage page answers 429: measured, still wrong after 44 minutes. The same mix came on a whole daemon of 0.22.3 with a made-up Claude Code, by the switch that the rotation sends.
- So a kept full window that a reading gives another reset time (more than 2 minutes off, or none), or does not list, is in doubt: it holds on until readings have said so for 50 minutes with none between that has the old
  time ("since" in the file), or until its own reset. A lower use before the same reset counts at once. A real early reset frees its account 50 minutes late. The log, with the earlier of the two times: "... weekly was at
  98 %, and a reading that says otherwise counts from <time> on. So <id> ...".
- What a reading shows full while the old window is in doubt is kept beside it, each with its own percent and end; the one that ends later is named. When the old time comes back only the old one stays.
- The app's probes say "7d" and "5h" where Paseo says "weekly" and "five_hour": one window each (`windowName` in `shared/model-window.ts`). The app never lists a model's own week, and its
  probe can go half: the five hours with a number, the week with none (seen live 12-28 at 04:38 UTC, and a lead was moved to an account at 98 % of its week). So a reading of the app says nothing of a window
  that it gives no number for or does not list: a kept full one stays, and does not age, until its own reset or a reading that has a number for it.
- With no kept window: an account whose probe does not say how full its week is has no known room. It comes after every rolling account that is known to have room, for a move and for a new lead, and is still taken when there is no
  other. That holds among the rolling accounts only: a fallback is looked at when every rolling one is out, in the config's order, whatever is known of its room. Such a probe does not end a limit that a turn's error told either. Left open: while Paseo's usage does not read at all, and for a doer, such an account still counts as read by its five hours; to refuse it there would keep everyone off an account whose probe always goes half.
- The time of the last reading goes on in memory at each look, also when it showed room, so a late older reading neither frees an account nor puts it out. The file has it up to 10 minutes older while nothing else changes, so who reads the
  file (a command, a controller that starts) takes a reading of the app as newer only when it is more than 10 minutes later. Until then it ends nothing, and what it shows full is kept beside the rest. What a look reads itself is always newer. Its time is when
  it was asked for, not when the look comes to it (a doer's second reading and the first doer's too): of two keepers that read seconds apart the later reading stands, whichever writes last.
- A window that is listed with no percent but with its own old reset time is in doubt no more, also when the reading gives no other window; its percent stays. So is one that the app's probe shows full with its own reset time.
- Open there: two changes of account within 50 minutes, with not one right reading between them, free the account 50 minutes after the first. Paseo reads Claude anew each 15 minutes, so that needs its usage page to refuse
  all that time, or no agent on the account to read it by. Left as it is for that reason.
- Open there: an account with no kept full window (never read full, or by an older controller) is not guarded. An event that names no reset time would give the wrong use with the right time. The other way round, an account with room that
  reads full by such a mix stays out up to 50 minutes longer.
- Open, from Astra's last review (12-28), each needs rare timing:
  - the clock set back by less than 2 minutes: a reading counts again only when the clock has passed the time of the last one;
  - each account of each host keeps one empty entry in memory after a reading with room, never in the file: a handful;
  - a first reading between the two keepers' points (92 %, with 95 and 90) that the higher one read later is not kept, so the lower one's own earlier request frees nothing it knew, but does not learn of it either;
  - `server/token-room.ts` drops a window of the app that has no percent, so its reset time cannot end a doubt; Paseo's can;
  - `fullOuts` (the commands that start a lead) dates a reading by the `now` of its caller, taken before it asks.
- Open: the app's Engines view (`app/src/paseo/engines.server.ts`) and `mission move --check` do not look at the kept windows. For the view, `fullOuts` beside `modelOuts` is enough.

## A lead goes only to a Codex that is known to work (12-27, leg lead-known-room; live on smith since 12-27 22:01 UTC)

Seen live on 12-27 at 13:26 UTC: Claude near `switchAt`, a fallback `codex` with no sign-in and so no usage reading. The rotation took "nothing known" for room, sent leads there and, with `running: "interrupt"`, stopped their turns. The changes are in the controller and in a new lead's start; one sentence of a start is new, all other words of the CLI are as before.

| Where | Old | New |
|---|---|---|
| A lead whose account is out, and the pick is an account of the other kind with no usage reading (or one with no used percent) | moved; with `interrupt` its turn was stopped | moved only when a heartbeat or a turn was answered there in the last 24 h and no refusal came after it. Else the next fallback is tried |
| The controller's log, when no account is left for it | "accounts: lead <id> (<project>/<mission>) on <host> moves from claude to codex" | "accounts: lead <id> (<project>/<mission>) on <host> stays on claude: codex gives no usage reading and no answer: no move to it" (two: "codex and codex-b give …: no move to them"), once until it changes |
| `mission road` of a lead that stopped on its limit then | no line, as the unknown Codex counted as room | the wait line of today, with the time of the reset |
| A turn that failed with a Codex text of a missing or refused login | an error like any other: the lead stayed there | the login is refused: the account is out, and the lead moves to one with room, as with Claude's texts |
| Which usage reading shows that an account works | any with a used percent | one with a used percent of 0 or more in a window whose reset has not passed; a window with no reset time counts |
| A refused login of a Codex account | out until a turn is answered there | out until a turn is answered there, or its usage reads: 30 minutes after the refusal; refused again with no answered turn in between, 24 hours after it. Kept over a restart of the controller. Claude's rule stays |
| The controller's log then | "accounts: codex on <host>: its login is refused: out until a turn works there again" | the same, and for Codex ", or its usage reads after 30 minutes (24 hours when that did not hold before)"; at the end once, as before: "accounts: codex on <host> works again after its login was refused" |
| `mission new` and `start` with every rolling account out, and a fallback of the other kind | started on the first fallback that is not out | started there only by the same rule: a usage reading, or a heartbeat answered there in the last 24 h. Else the next fallback; with none, the lead starts on the account it would have had with no fallback |
| `mission new` and `start`, and an account whose refused agent moved away | the error went with the agent, so the account was picked again | out while the controller's `.account-memory.json` holds the refusal, as with the limit of one model; that file changes only while the controller runs |
| What such a start says | "mission: every account is out; claude is back first, at <time>: the lead waits until then" | the same and "; codex gives no usage reading and no answer: the lead does not start there". On a host with none of the rolling accounts only "mission: codex gives no usage reading and no answer: the lead does not start there" |
| An "available" usage reading with no used percent (or only of windows whose reset has passed), in the check of the accounts | "usage ok"; no heartbeat asked it, and its last heartbeat's word was lost | as no reading: a heartbeat asks it, and its last word is kept |
| A look at a host with nothing to move | read the turns of a chat on an account of the other kind | reads none: only while a lead's own account is out or at `switchAt`, and never with `same-family-only` |
| The check of an account with no usage read and no cheap model for its kind, in `.account-probes.json` | "no usage read: waits on a heartbeat" | "no usage read, and no cheap model for its kind: nothing checks it" |

- A move inside one kind is as before: a long-term token gives no usage reading and still takes a lead. Doers are as before too: they want a usage reading for every move (server/doer-heal.ts unsafe).
- The 24 h are this leg's own choice. An idle Codex chat of last week shows nothing of a sign-in that is gone today.
- The Codex texts are from its source at 0.180.0 (test/fixtures/codex-login-words.txt has the files and lines). Nothing asks Codex by itself while `probe.cheap` has no `codex`: after a refusal and a new sign-in its usage reading ends the wait, or sooner one message to any chat on that account (README).
- A hole that is left: Paseo 0.22.3 gives its Codex reading under the one id `codex`, and that reading can come from an OpenCode or a Pi login while Codex itself has none. A lead sent there for it is refused; that costs one try, and after it one a day.
- After a reading ended a refusal, only an answer from after that end shows that the account works; one from before the refusal does not.
- A start looks at one moment and does not read turns: an account that only a chat's turn shows to work takes no new lead, though a move may go there. It also counts an agent that stands refused for up to a day, when the controller has ended that refusal by a reading. The rolling accounts of a rotation of both kinds are picked at a start as before: the rule is for `fallback`.
- A first refusal is each one with no reading that ended an earlier one: several agents refused in the same minutes stay at 30 minutes, counted from the last of them.
- The app shows nothing for a check that is not known, and compares neither text.

## What the output says that is new (12-26, next-join-2; installed 12-27)

The human sees these after the install. All other words are as before.

- `mission cloudflare run -- cf …`: a new command, for a local lead or doer. Its words are in the next part. Two more, both exit 1: `Only a local mission lead or doer can run Cloudflare.` and `Use the Cloudflare account chosen in Accounts. Leave out overrides and debug flags.` The private file cannot be read, or others can read it: `Couldn’t read the private Cloudflare keys. Check Accounts on this machine.`
- `mission rules`, and what a new lead gets, end with one line more when its project has a key: `Cloudflare for <project> uses <key> · <account>. Run mission cloudflare run -- cf tunnels list. You can use everything this key allows.` Not for a lead on another host, and not when the config has no `appStateDir`.
- The key is chosen in the app, under Accounts, from the app's release 31 on. The install of the command has a step of its own for the word `appStateDir`; the human is asked for it.
- `mission start --host`, when the link is down: after `start the lead again soon` it says `If it stays down, port <port> may be taken there: give it another one in the config (hosts.<name>.port)`.
- `scripts/linked-host.sh look` and `install` count the room disk by disk, say when port 47100 is in use or could not be tried, and name what stands beside the new server's place. `install` refuses when a disk is too small.
- `mission` no longer reads the `.env` of the folder it is called in. Who set `MISSION_CONFIG`, `MISSION_LEDGER_DIR` or the like there sees another ledger or the usual config now: set it in the shell. A check (`mission open --check`) that counted on its project's `.env` reads it itself, as in `set -a; . ./.env; set +a`.
- `mission doctor` has no new line.

## Which commit a start puts the lead on (12-26, leg start-branch; not installed)

Each `mission start` asks origin for `m-<slug>` and brings the mission's worktree there, here and on a host (`shared/branch.ts`; one
script for both cores and for a host's terminal). It throws no work away: the commit that is there gets a ref of its own,
`refs/mission/kept/<branch>/<sha>`, before anything moves; a look that git does not answer stops the start; and it moves only where no changed
file and no file outside git, an ignored one too, is in the way. New output, all of it before the lead starts:

| When | What the start says | It goes on |
|---|---|---|
| Origin had more | `m-<slug> is at origin's <sha> now: <n> commits that this worktree did not have` | yes |
| Work that is only here | `m-<slug>: only in <dir>, not at origin: <n> commits and <n> uncommitted files` | yes |
| Commits that no other branch has left it | `Commits that no other branch has are kept: refs/mission/kept/…` | yes |
| Main cannot come on top of a branch that landed | `main could not come on top of m-<slug>: the lead merges it` | yes |
| A merge, rebase, cherry-pick, revert or bisect is open | `a rebase is open in <dir>: it stays as it is` | yes |
| The same, and origin has more | `origin's m-<slug> (<sha>) has <n> commits that <dir> does not have, and a rebase is open there: nothing is changed. …` | no |
| Git fails | `git gives no answer about m-<slug> in <dir>: git <word>: <its error>. Look there …` | no |
| Origin does not answer | `origin does not answer: m-<slug> is as the last fetch left it` | yes |
| Both sides have work | `m-<slug> went two ways: <dir> has … that origin does not have, and origin's … Bring them together there …` | no |
| Uncommitted files in the way | `origin's m-<slug> (<sha>) has <n> commits that <dir> does not have, and files there that are not committed are in the way (<file>, not in git) …` | no |
| Another worktree has the branch | `m-<slug> is taken: <dir> has it, so Paseo made m-<slug>-1. That worktree is gone again. …` and the command that frees it | no |
| The worktree has the workspace of another mission | `the worktree <dir> on m-<slug> has the workspace of <key>. Retire that …`; nothing is touched | no |
| The other Paseo's worktree, same clone | `m-<slug> is taken: the worktree <dir> of host <name> has it, on this same clone. …` and that command | no |

On a host each line says `on host <name>`. A start that stops writes no ledger line and leaves no lead and no token. A mission that worked in a worktree on a
host gets one here too, also with no `worktrees` in the config. A branch that landed squashed gets main merged on top, so the lead
reads the newest handoff and its push still goes. A worktree that an older start put on `m-<slug>-<n>` stays on it. It needs git 2.38 or newer
on a machine where the branch has work of its own. `host: here` is written once the lead is there. The kept refs stay until a person takes them away: `git for-each-ref refs/mission/kept`. A start in a clone of
depth one can stop with "unrelated histories"; `git fetch --unshallow` there. `start`
does not make the mission's schedules again; `migrate` does. `mission daemon start` makes the ledger folder of a new home.

## Is a machine ready for a project (12-26, leg host-ready; not installed)

The new command, the flag and the lines below wait for the human's yes, with the install.

`mission ready <project> [--host <name>|here|all] [--json]` looks at a machine and says for each thing: ready, missing or unknown. With no
`--host`: each machine with a clone of the project. Exit 0: all ready; 1: something is missing; 2: something is unknown. `--json`: a line of
`{project, machine, kind, name, state, says, at}` for each thing. It names things and never says what is in them: no value, no sign-in, no mail address.
It changes nothing in the project's files or at origin. It does fetch origin/main in the clone at home, as every start does. When origin does not
answer that fetch, the row `git list` is unknown ("Origin did not answer, so its list may be old.") and a start on a host is held. When home has no
clone, the list comes from the machine's own clone as it is there; that one is not fetched, so its list can be old.
On a machine whose Paseo has no workspace it opens a hidden one for the look and takes it away again. One that could not be taken away is said with
its id. It opens none in a worktree or a folder that the Paseo there made itself: the end of the last workspace in such a folder deletes the folder.
The clone is then unknown. A Paseo keeps a project entry for a folder that had a workspace; Mission does not take that away.
What did not come, because the look was cut, is unknown and never ready.

It always looks at: Mission's Paseo there, the clone, its remote, a fetch, a push (`git push --dry-run`), 5 GB of free room, an account that
a lead can run on. More when the project has a list, `mission-needs.json` at the top of its repo, on main. Names only:

    { "tools": { "bun": "1.5", "gh": "" }, "env": ["NAME"], "secrets": ["NAME"], "signins": ["github", "claude or codex"], "setup": "bun install" }

A tool has its lowest version, or "" for any, or with "=" one version ("What 'ready' says more exactly", below); with "" the look only asks if it is there and does not run it. An entry that looks like a key
(ghp_, github_pat_, sk-, or longer than 64) is refused by its number. `setup` is for people and for a later leg; nothing runs it. A value or a secret counts when the
environment of the machine's Paseo, `mission-values`, a login shell or `.env` in the clone has its name.

| When | Before | Now |
|---|---|---|
| `start --host <name>`, `new --host <name>`, or a start that the ledger's note sends to a host, and it is not ready | The start failed late, or the lead's first push or turn did. By then the lead before could be gone | Exit 1, before a lead ends and before anything is made: `host <name> is not ready for <project>, so nothing was changed:`, a line for each thing, and `mission ready …` for all of them |
| `start --host <name>` while the lead before still runs | `<key> has a lead …` | The look comes first, so the human reads what is missing before the lead is retired. Ready: the known line |
| `migrate --host <name>`, not ready | Its check before the move did not look for these | `preflight FAIL …` for each thing; the lead stays and works on |
| The pick finds the least loaded host not ready | The lead started there | `host: <name> is not ready for <project>, passed over (…)`; the next one is looked at, or home takes it |
| `--anyway` with `start`, `new` or `migrate` | unknown | The human only. It says the same lines and goes on |
| `retire` of a lead on a host | The worktree there was not named | `only in <dir> on host <name>, not at origin: <n> commits (<sha> <subject>; …) and <n> uncommitted files. They stay there: …`. No line when origin has all. When the workspaces of that host do not read: `mission could not look at what only host <name> has of <key>`, with the word to look there first |

A lead at home is never held back by it: `mission ready <project> --host here` only shows it. The plugin's own tools start no lead on a host and do not ask.

What it cannot see: a stored sign-in can be out of date. For Claude and Codex it takes the word of the machine's Paseo about the account; another agent is
tried there with an empty session and no turn. When that Paseo has no usage to ask for an agent, the line says that only the first turn tells, and does not hold a start back. A question that failed is unknown, and does. A dry-run push shows the right to push, not
a rule of a branch or a hook at origin. A project with no remote at home may go to a host with none (the human, 12-16).

## What "ready" says more exactly (12-27, leg ready-more; live on smith since 12-27 22:01 UTC)

Only what `mission ready` and the look of a start say; the look still changes nothing on a machine and shows names only.

| Where | Old | New |
|---|---|---|
| A tool in `mission-needs.json` | `"1.5"` is the lowest version, `""` any | the same, and `"=1.5.0"` is that one, `"=1.5"` each 1.5.x. Longer versions fit too: 1.5.0.1 is a 1.5.0. A suffix (1.5.0-rc1) is read by its numbers |
| The row of such a tool, when it fits | "bun 1.5.3 is there." (a lowest version; it stays) | "bun 1.5.0 is there, the list asks for =1.5.0." |
| The row of such a tool, another version or none | - | "bun 1.5.0 is needed, 1.5.1 is there.", "bun 1.5.0 is needed, it is not there." The "=" is left out here: the app shows such a row only when its words fit its pattern |
| A Mission from before this that reads a list with "=" | - | refuses the whole list with its known words: "entry 2 of tools is not a name and a lowest version (\"\" for any)" |
| A project without a list, row `git list` | "The project has no mission-needs.json: its tools, values, secrets and sign-ins were not looked at." | "The project has no mission-needs.json, so only the general part above was looked at: not its tools, values, secrets and sign-ins." State ready, as before |
| The account that is looked at, for `<project>/reporter` in `start`, `new` and `migrate` | the lead's and the rotation's | the config's `reporter` and the rotation's |
| `mission ready`, where `reporter` is another account than the lead's | no word | a row `signin reporter`: "The project chat can run on codex, claude (a stored sign-in; it can be out of date).", with "Not on codex, which the config names for it: <why>." when that one is not signed in and "Whether it can on codex, which the config names for it, is not known: <why>." when the question failed. With no account: "The project chat has no account there that is signed in: codex: <why>." When the question failed: "Whether the project chat has an account there is not known: codex: <why>." Always state ready: it stops no lead |
| `mission migrate`, "note login <account>: …" | the lead's account and the rolling ones | the `fallback` ones too |
| `mission ready` of a host, Mission's hooks | no word | a row `paseo hooks` for the Claude accounts a lead can run on there: "Mission's hooks are in the settings of claude.", "Mission's hooks are not all in the settings of claude-b: a lead runs without them. To put them there: mission-setup --host <name>.", "Taken out by hand for claude, and they stay out. To put them back: mission-setup --host <name> --hooks-again.", "The settings of claude have the hook of a checkout of Mission, and mission-setup leaves them alone: whether all of the hooks are there is not known.", "Not known for claude-c (its settings do not read).". With no whole answer: "Whether Mission's hooks are in the settings there is not known: its answer did not read." or "… no answer in time." Always state ready |
| `mission send`, a note that is held for a lead here with no prompt hook (Codex, OpenCode, omp, Pi) | "waits for the lead's next turn: mission inbox <key>" | "waits until a --now message takes it along or the lead runs mission inbox <key>" |
| The same for a lead on a linked host | "waits for the lead's next turn: mission inbox <key>" | "waits until a --now message or the reporter's word takes it along" |
| `mission inbox`, the last line, for a lead here with no prompt hook | "held notes go with the next turn of the lead of <key> (a Claude lead: its prompt hook), or with a --now note or the reporter's word to it; none of them starts one" | "held notes wait: the lead of <key> has no prompt hook, so its next turn does not take them. A --now note or the reporter's word to it takes them along, or the lead reads them with mission inbox <key>; a held note starts no turn" |
| The same for a lead on a linked host | as above | "held notes wait: the lead of <key> is on a linked host, where its next turn does not take them. A --now note or the reporter's word to it takes them along; a held note starts no turn" |

- The hooks row asks the program of `mission-setup --host` what it would do (its dry run), so both judge a settings file the same way. It needs node or bun there, writes a program file in the temp folder for the moment, and reads the folders of the accounts from that machine's Paseo. This machine is not looked at: `mission doctor` does that. A start does not ask for it. The question has 15 s for all of it, and the look goes on without its answer. Only words that Mission knows come into the row, in its own words: no text of the terminal and no path.
- The accounts of the project chat are asked apart from the lead's: a try of them that fails leaves the lead's row as it is.
- With no prompt hook: a lead on a linked host (three hooks go there, not that one, and `mission inbox` does not run there), and a lead here on Codex, OpenCode, omp or Pi. A Claude lead in a private home cannot be told from here and keeps the old words. `mission inbox` asks no daemon, so of an account with a name of its own (built on Codex) it does not know the kind and keeps the old words too; `mission send` asks, for 2 s at the most and before it writes the note; with no answer it keeps the old words.
- The rules a lead gets still say "Mail waits for the lead's next turn": not changed here.
- The pick of a machine never sends the project chat to a host, so it goes by the lead's account as before.

## Each profile has its own usage reading (12-27, leg usage-names; live on smith since 12-27 22:01 UTC)

Seen on a host with Paseo 0.22.3: "claude" and a profile that extends it with a folder of its own. Paseo's list gives two reports with the one id "claude"
and does not say whose they are (0.22.4 is the same). So the controller took the first for "claude" and had none for the other.

| On a machine with two profiles of one harness | Old | New |
|---|---|---|
| The reading of "claude", the daemon's own login | the first "claude" of the list, which can be the other profile's | that of an open agent that runs on "claude" |
| The reading of a profile that extends it | none, ever | that of an open agent that runs on it |
| Before the first agent of a profile is open there | "claude" had a reading, maybe a wrong one | none for that profile: `mission ready` says that only its first turn tells, the accounts page and the probes say "no usage read: waits on a heartbeat", and no move that wants a reading takes it. For an account of the rotation the next heartbeat opens a chat (one short turn on the cheapest model), and from the look after it that chat gives the reading. A profile outside the rotation has none until somebody starts an agent on it |
| The controller's log | no word | "accounts: <host>: no usage reading for claude-b (no open agent)", once, and again when it changes or after an hour |

- One profile of a harness, under the harness's own name, and one report: the list as before, and nobody is asked.
- How: Paseo's `listUsageReports` with an agent's id goes by the login of that agent's own environment. Each profile gets one question at a look, all at once, 5 s each with its checks. The agent must run on that profile, with no move to another one in its queue, and must still do so after the answer; the answer must have exactly one report of the harness. Else there is no reading for that profile, and the others keep theirs. The name of the account in a report is not looked at, kept or logged.
- Other words in the log for "no open agent": "no agent that stays on it", "its agent moved", "no single report" (a sign-in by token has none), "no answer in time", "Paseo does not say", "its agents do not read".
- What it cannot see: an agent that was open before somebody changed the folder of its profile still runs on the old one, and gives that one's reading until it is started anew.
- The code: `server/profile-usage.ts`, asked by `usage()` of `server/daemon-port.ts`; so the rotation, the Codex watch, the heartbeats, `mission ready` and a start all have it.

### A heartbeat whose workspace was deleted (12-27)

| On a host where the hidden workspace "mission heartbeat" was deleted | Old | New |
|---|---|---|
| The first chat of an account there | "its heartbeat did not start: Failed to create agent: Workspace wks_... not found", again at each beat | it starts in a fresh workspace |
| The beats after it | the same line | they find the fresh workspace by its name; no new one |

- Why: Paseo gives the same key the same answer for good, also the id of a workspace that is gone. The fresh one has a key with the time in it, as after an archive.
- Only when Paseo's words say that a workspace is not found, one more try at a beat, and only when its list of workspaces reads: with no list the next beat would make one more. Another thing that is not found is said as before.
- The broker's workspace does not have the fault: when it takes no terminal, for any reason, the broker goes to another of Mission's workspaces there and then to a fresh one. `scripts/far-lead-proof.ts`, run by hand, had it, and now makes a fresh one too (no test).

## A lead keeps its Mission tools when home was away at its start (12-27, tools-after-move; live on smith since 12-27 22:01 UTC)

Two leads on a linked host changed their account while that host's Paseo stood still for 60 to 90 s. Their new Claude Code got "home not reached" from the broker, marked the server mission as failed, and both worked for two hours without `mission_doer`.

Measured on 12-27, started as Paseo 0.22.3 (Agent SDK 0.3.354) starts them, in made-up homes with no sign-in and a made-up model:

| The MCP server at the session's start | Claude Code 2.1.358 | Codex 0.180.0 |
|---|---|---|
| tries, and the wait between them | 4 tries; 0.5, 1.5 and 4 s; each try 30 s at most | refused or 503: 3 tries; held: one try of 30 s, and none after it |
| refuses, or 503 at once | 4 tries in 6 s | 3 tries in 1.5 s |
| 503 after 2 s (the old broker) | 4 tries, over at 22 s | 3 tries, over at 7.5 s |
| holds, then answers (10, 25, 40, 70, 100 s for Claude Code; 10, 25 s for Codex) | connected at the answer; with no answer it is over at 126 s | connected at the answer |
| holds 40 s or more | connected on a later try | failed at 30 s |
| cuts the connection after 10 s | 4 tries, over at 51 to 66 s | 3 tries, over at 30 s |
| after the last try | never again, also not at a new turn | no later try seen in 130 s, with no turn |

A session that is connected gets a 503 as the error of that one call, and its next call works.

What the hold costs: Claude Code's first turn waits for the first try, so it can begin up to 30 s later while home is away. The turn then starts without the tools and gets them in the middle, as soon as home is back (seen with a turn of 57 s, home back at 40 s, the tools in the model's next request).

| | Old | New |
|---|---|---|
| Home is away, and a lead's session starts | 503 after 2 s | the broker holds the request until home is there, 40 s at most; the client lets go first and asks again |
| Home comes back, and several wait | the first to come gets the first stream | the one whose time ends first: a call is not behind the held starts. One whose client went gets none. At most 128 are held at once |
| A request that is over 16 KB, slow, or not clear | 503 after 2 s | the same: it is not held, and not read on |
| Home is away, and a running lead calls a tool, or the `mission` command of the host asks | 503 after 2 s | the same |
| Home comes back after its link to the host ended | it killed the broker there and started a new one: what waited was cut, and the port refused for a moment | it goes on with the broker that runs; a new one only when a list that reads has not that terminal, or when it gives no stream in 5 s. A list that fails ends the round, and the next one looks again. A controller that starts anew still makes a new broker |
| The account of a far lead changed, or of a doer with home's own credential, and its session never asked for its tools | nobody saw it | when a turn on the new account is seen for 3 minutes: one line for that change in the controller's log, `tools: lead <id> (<key>) on <host> changed to <account> and its session never asked for its Mission tools: ...` |
| `mission road` of that mission | no word | under the count, a line for each such agent, until its session asks, it changes again, or it is archived or retired: `The Mission tools of the lead did not come after its change to <account>. Reload the agent in Paseo when no turn of it runs.` (or `of doer <id>`). Only for an agent that still holds its credential for home, so never of an old lead. A new lead sees the lines in its first words too, for these hold the road (`src/mission/rules.ts`). A new line of output: the human said yes to it on 12-27 |

- What waiting does not cover: Codex when home is away for more than 30 s, Claude Code for more than about 2 minutes, and a port that refuses (a host that starts, a controller that starts anew). There the new line says it.
- Nothing reloads the agent. Paseo's reload ends a turn that runs, and it has no "only at rest", so a turn that begins between the look and the call would be cut.
- The line is not said for: a session that starts again on the same account, a change while the controller did not run, a lead of home, a lead whose tools come by the plugin, a doer on its lead's token (it asks home with the `mission` command, call by call, and has no session to lose). It is in `mission road` only, not in the app.
- The code: `server/broker.ts` (`starts`), `server/host-broker.ts` (`sameBroker`), `server/tools-came.ts`; the file `.tools-missing.json` beside the ledgers. The broker's code goes to a host with each start, so a host needs no install.
- The broker says no word of a request in its lines, so no token either.
- Way back: an older version does not read `.tools-missing.json`.

## The leads' port on a host can be taken by chance (12-27; the container's part is in the code and tried, no worker has it yet)

The broker listens on 47100 on each linked host. Linux gives the ports 32768 to 60999 to outgoing connections, so while no broker holds 47100, a connection of any program there to 127.0.0.1 can get it as its own port. Not seen live; found when a test failed the same way.

Measured on 12-27 in a network namespace of its own (Linux 6.12, the broker's code of fbb524e1, the range made narrow so that it happens at once):

| | 47100 not reserved | 47100 in `net.ipv4.ip_local_reserved_ports` |
|---|---|---|
| Outgoing loopback connections until no port is left | one gets 47100 | 47100 is the one port that none gets |
| The broker starts while they are open | fails after 8 s: "lead port: listen EADDRINUSE" | up in 0.1 s on 47100 |
| The one on 47100 closed | the broker fails for about 60 s more, then it is up | does not come up |

- What it does: home tries again until the port is free, so it heals by itself. Until then the leads on that host have no Mission tools: about a minute after a short connection, as long as it is open for a lasting one. It can begin only while no broker holds the port: a new controller, a restart of the host, home away for over 2 minutes. A connection to another machine does not count. It is as old as the broker.
- The container: `container/run` reserves the port in the container's own network, at the pod when there is a gate. That needs no root on the machine. It counts from the next start of a container with this `run`; the image does not change.
- Tried on 12-27 with podman 5.8.5 with no root rights (Linux 5.14) on the machine of a linked host: a container for trials with this `run`, the image that was there and an empty home, once without a gate and once with one. It is up after 1 and 2 s. In it, and in the gate's container, the setting says 47100, and the broker's code of fbb524e1 listens there. Without the gate, 14,135 outgoing loopback connections were held open at once, until each other even port was taken (Linux gives those first): none got 47100, and the broker started beside them in 73 ms. With the gate, a name on its list still answers and another one is refused. Only the trial's own container, gate, pod and folder were removed; the worker there kept its container and its start time. Not tried with docker.
- The normal hosts do not have it. There it is root work, and it waits for the human: `net.ipv4.ip_local_reserved_ports = 47100` in a file in `/etc/sysctl.d`, then `sysctl --system`. The setting is one list: when the machine has ports in it already, add 47100 to them.
- The broker did not change (the lead, 12-27): it is rare, and another default port would cost each running lead a reload, since its URL holds the port.

## Cloudflare for a project (12-26, cloudflare-use, awaiting install)

Duke, 12-26: Q53 A, agents of the project use the key directly.

A local lead or doer runs `mission cloudflare run -- cf tunnels list` in its working folder. Mission takes the project from the caller’s record. Set `appStateDir` in Mission config to the app’s absolute state directory. Accounts keeps the pick and key in `cloudflare/keys.json` there. A lead started on another machine gets no hint about this machine’s choice. Mission buffers output until cf exits.

| Example for project journal | Stderr | Exit |
| --- | --- | --- |
| Works, no tunnels | `journal · Publishing · North` and `[]` on stdout | 0 |
| No pick | `Choose a Cloudflare key for journal in Accounts.` | 1 |
| Key gone | `The Cloudflare key for journal is missing. Choose a key in Accounts.` | 1 |
| Key invalid | `Publishing needs a new key. Replace it in Accounts.` | 1 |
| Account gone | `Publishing can’t see the chosen account. Check again or choose an account in Accounts.` | 1 |
| State directory unset | `Set appStateDir in Mission config.` | 1 |
| No cf | `cf is missing here.` followed by the install location | 127 |
| Wrong usage | `usage: mission cloudflare run -- cf tunnels list` then `Use only commands that finish. Leave out tail and tunnel run.` | 1 |
| Output over 32 MiB | `cf output exceeded 32 MiB. Ask for less output.` | 1 |
| Stopped by SIGTERM | `cf stopped by signal SIGTERM.` | 143 (128 plus the signal number) |
| Launch throws | `Couldn’t run cf. Check the local installation.` | 1 |

Mission gives `cf` the chosen `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in its environment and passes back its output and exit code. The account is a default. The key grants all its permissions, including on other accounts. A program can copy or disclose it. Mission masks the exact token in each output stream separately. That cannot hide an encoded token or one split across streams, or isolate programs running as the same user.

## Mission
The lead assigns the work, handles interruptions and checks the result. The doer builds, tests, commits and ships within the brief.

## Project chat

The human asked on 2026-12-23 for concrete talk and silence when nothing needs saying. Answer direct questions. Handle background updates internally unless a decision, a blocker requiring the human, or a requested verified outcome warrants a message. Do not report a routine refresh, acknowledge messages or greet on every reopen. Check the running session's manager rules separately from the shared UI reference. The CLI on the machine can be older than the app's reporter binary.

On 2026-12-23 the human required mission isolation through the project manager, responsive follow-up and high quality. Project chat owns dependencies. Queue same-project peer requests to the verified project reporter, including requests from remote leads and urgent messages. Leave the intended peer inbox untouched. If the manager cannot be verified, report the blocker and continue independent work. Record the waiting leg, owner, next checkpoint and acceptance check. Send only the relevant question or verified result with `--ask`. Check that the waiting work resumes. Existing messages stay in their ledgers. Check both cores with `bun test test/manager-send.test.ts test/tinker/rules-mail.test.ts test/session.test.ts test/project-chat.test.ts --timeout 30000`. Live rollout needs the CLI and controller together, plus refreshed rules for existing leads.

On 2026-12-23 the human asked to build one primary conversation per project, starting with Create. This extends the scope below to the reporter's rules. Keep the existing `<project>/reporter` lead, ledger and handoff as its identity and memory. Opening the same project twice must return the same chat. Refresh the board before relying on a previous handoff. Record durable preferences and decisions with their source, and keep projects separate.

The talker answers from project evidence, asks when the destination is unclear, and queues work to the owning mission lead. Only the human's instructions travel as their word. A question from the talker uses `--ask`. A successful queue means the message was accepted. Check the receiving mission's evidence before reporting progress or completion. The mission lead assigns implementation to its Mission doers.

Slice quiet-reporter (12-26, not installed; server/manager-updates.ts). The project chat is woken for an ordinary change (a leg now or done, a close, a
failed check) once in 30 minutes at most. The first change after a quiet half hour starts the wait; it does not go at once. Each question to
the human (a leg that becomes ask, or an open ask that gets other words), `mission doer stop` of a doer and `mission retire` wake at once, by the leg's
state and words and by the line that the command itself writes. Such a wake carries what waited, and the 30 minutes start again. An unread wake holds the
next one at once for a minute. News that the chat read by itself drops the wait. When a wake could not go (no
project chat, or its send failed) and the chat reads the question meanwhile, what came after it goes 30 minutes after the last wake, or
30 minutes after that reading when there was no wake in the last half hour. A reading always ends the id of the wake that could not go, and what goes later has one of its
own: Paseo gives a second message with an id it has delivered to nobody. So one wake too many can come when a reply was lost, and none is lost. With no reading, a wake
whose reply was lost goes again with the same id. The wait, its start and the id of a wake are in
`.manager-updates.json`, so a restart keeps them; an older file reads. The words of an ask are not in it. When the clock goes back, the wait starts
again from the new time.

Replay of the recorded ledgers, with the news marked as long after each wake as it took in the record (8 and 9 s, the median). 12-24 00:00 to 12-25
03:55 UTC: 596 wakes before, 162 now. 12-25, 24 hours: 621 before, 143 now. With an open ask's other words left to wait, as the human's yes does not
want it: 137 and 124. With the marks as they were recorded the older version gives 508 and 521 (the marks belong to its own wakes, so they do not
compare with the new one).

**An install** writes no line in a ledger and has no signal: its leg going to done waits like any other change. So the lead of an install tells the project
chat itself, right after it: `mission send mission/reporter "<what was installed, its commit, what to look at>" --now`.

The way back to an older controller. It reads the file. A batch that waits, with no wake before it or with the last wake read, goes at once. A batch
that waits behind a wake nobody read does not go by time: it goes with another change that comes a minute or more after that wake, or once the chat marks its
news as read. A change inside that first minute waits with the batch, and with neither of the two all of it waits for good. After the way forward again the first ordinary change goes at once, and one
more wake goes for the asks that the older one has told already. Switching the updates off (`mediator` not on) drops a batch that waits, up to 30 minutes of
news; the news themselves stay in `mission news mission`.

What it does not do:

- An ask that is said again with the same words waits. The stop of a reviewer, a doer that ends by a fault or a limit, and a close by the controller wake nobody.
- At the install the state file of the older version does not say which changes were questions. So a change
  that comes while the controller is swapped wakes at once, not after the half hour, when its ledger has an ask or a stop, also an old one. That is one wake for
  a project at most, once. Without a change nobody is woken.

The app owns the sidebar. Keep the project chevron and add button, remove the left selection stripe from the heading and pin **Project chat** first in each expanded group. Give it a conversation icon, message preview, time and unread state. Keep ordinary mission rows and their ordering. Opening a group alone must never start an agent.

Verify with `bun test test/project-chat.test.ts test/session.test.ts test/send-mediator.test.ts test/plugin-send.test.ts --timeout 30000` and the app's phone and desktop checks. Check first open, concurrent opens, return after reload, a failed start, an ambiguous owner, and queued routing to a busy lead. Use a compatible app CLI pin before enabling creation. Keep live installs separate from the build.

## Done when
(Rewritten 12-21 14:35 for the doer model. The first list, with workers per leg and claims per leg, is in git history.)
- Both finite and long missions delegate builds to registered Mission doers. Test startup and resume in test/doer-only.test.ts and test/session.test.ts.

- After a compaction or a new lead, the lead finds its doer from the page (`Doer: <id>`) (rules text; test/doer.test.ts).
- The two cores print the same rules (golden tests).
- The loop: the Stop hook holds a lead's turn end while a leg is ready and no doer runs; WAITING: jobs passes; on smith
  and on vibea (test/loop-hold.test.ts, test/far-hold.test.ts; live hold seen 14:24 on smith).
- A doer writes its own mission's ledger, at home and on far hosts, and never another mission's (test/far-doer.test.ts;
  live: the work/perf doer, 14:32, as paseo-3267081@vibea).
- Speed: a doer's report reaches the lead on finish, not through the mailbox; turn times before and after the fix are on
  this page (scripts/turn-times.ts). Measured 14:38 (rough, shared box): smith turn median 83 s before 10:33, 208 s with
  the hold bug, 77 s after its fix (13:05), 12.5 s with pairs (first 38 min); turns per hour 21, 8, 20, 28. Met.
- The pair is first class (the human, 12-21 14:40): `mission status` and the board show a DOER beside the LEAD;
  retire stops the doer; the app's mission row shows both states, and its screen shows the lead's and the doer's
  chats side by side, equal (browser tests + screenshots in dist/mediator-2/).
- Day count: over the day after 12-21 14:00, the pair missions do at least half of their build legs by a doer
  (scripts/delegation.ts --missions ... --since 2026-12-21T14:00:00Z). Baseline before: 4 of 503 build legs (1%).
  At 12-22 00:47 (11 h in): 62 of 81 build legs by a doer (77%).
  Final, 12-22 14:00 (24 h): 106 of 140 build legs by a doer (76%), 10 missions. Met. Lowest: create/zero-issues 35%
  (its doer was closed part of the day). `bun scripts/delegation.ts --since 2026-12-21T14:00:00Z --missions <10 keys>`,
  output in dist/mediator-2/day-count-final.txt.

## Not in
- A new command to start a worker. The lead uses the tool its harness gives (sub-agent or Paseo agent).
  Back when the day count shows leads cannot start workers.
- The goal-loop hold for Codex leads (no Stop hook there; the plugin would send it). Back when a Codex lead runs a long mission.
- The mailbox (mission-mediator, done). The project chat work above includes the reporter's rules.

## Must not
- Change the live tools in `~/.local/bin`, `~/.claude/settings.json` or a far host's files without the human's yes (each go-live so far: 10:33, 12:38, 13:05, 13:56, 14:31).
- Break old ledgers: a stream with no owner still reads.
- Send another mission a message that does not speed work up. Human 2026-12-23: "Let's not having mission interconnection unless it is improving the velocity, otherwise let those wait in queue, strictly prohibit no ack, btw".
  Read as: a message wakes a lead only when it unblocks work or stops harm; any other waits in the queue; no acks ("thanks", "got it", "noted").

## Way of work (trial for one day from 2026-12-23)
- The lead holds the process and the check. Human 2026-12-23: "the mission manager should hold and enforce the process, quality check etc, and it'll orchestrate the message / task / or change the mission to doer". The doer ships to main, sets its leg's text to "ready for check <sha>" (state stays now) with the proof, and never sets its own leg done; the lead sets it done or sends it back once. The doer uses no mission send: a question for another mission goes to the lead.

## How

- Before a commit goes to the reviewer or to a round, run the fast set, which is also the first part of the full round and stops it when it fails: `bash dist/mediator-2/full-round.sh <worktree> <sha> <out dir> fast` (root and app typecheck, the stamp, `test/client-imports.test.ts`, the test files changed since origin/main).
- The full round of a leg that touches `server/`, `shared/` or `src/` includes the app's server tests: `cd app && bun install --frozen-lockfile && bun --bun vp test run --project server`. The app reads that code, and the root tests do not run the app's.
- Run `sh dist/mediator-2/check8.sh` from this worktree to verify the installed CLI and controller, both remote connections, the active shim files and an isolated queued-mail delivery. The script uses Mission's daemon for remote calls.
- The release procedure is in `dist/mediator-2/golive-8.sh`. Its fallback `goback-7.sh` covers the local CLI, release and controller only. The Claude hook has a separate backup recorded in `dist/mediator-2/hook8.out`. Coordinate any app rollback with mission/app.

## Verify
- `bun test` and the golden tests pass; `mission rules` from this worktree shows the new lines.
- The day count script prints before and after numbers on this page.

## Delegation and communication
Human 2026-12-23 11:46 UTC, “Missions tend to still do too much work rather than delegation right now. Check and improve the com model”. The 12-24 decision supersedes the original workflow choice.

Give a live doer one scope and acceptance check. Queue routine changes by owner. Interrupt for harm or invalidated work. At review check the actual change and evidence, return a failed check to its owner, and mark the leg done only after verification. The launch brief and compaction reminder carry the same boundary. Tool enforcement remains on manager-tool.

Compare completed build legs with `bun scripts/delegation.ts --since <iso> --until <iso> --home <daemon-home> --home <beside-home> --json`. Before this change, 20 of 42 had a doer close as of 11:46 UTC on Dec 23. The closing actor is a proxy. Retired far leads absent from records can count as doers.

## Done (shipped to main)
- Lead rules + first message: mediator mode, goal loop, claims per leg (e9c8ed7e, f4a3d2d4, tests 0215cd3c 2268d503). Rules 7,853 -> ~6,416 chars.
- mission claim|free --leg, who shows leg and worker (1f3a4898, 5a76825a).
- Goal-loop hold in the Stop hook (55507bf0, 5787e28b); setup always installs it (8b5b22e2); hold-only where the plugin loads.
- scripts/delegation.ts baseline: 12-14..12-21, 4 of 503 build legs had a worker (1%) (95db1ead, 1ad41273).
- Test-world lock: token + guard, stale lock expires (82a8900c).
- Codex cross-review, 3 rounds: 16 findings fixed (dist/mediator-2/review*.md on the box). Full suite 1282 pass.
- far: --leg through the far shim, MCP tools and runner (567dd0f6); live at home 12:38.
- speed: the hold held WAITING: jobs ends (15 of 18 holds, +37 s each; smith turn median 83 -> 208 s). Now it trusts
  WAITING: jobs|workers (336d8bec, stamp cb9bed94). scripts/turn-times.ts measures turns per lead per hour (69ea9ab6).

## Next steps
Current as of 2026-12-23 08:27 UTC. Live-8 is installed. The empty remote host answers requests but has no Mission workspace for shim setup. Recheck after a workspace exists. Verify a fresh lead's tool path before relying on doer management. Two existing Codex sessions have a bash launcher that fails the same check on both builds (see `dist/mediator-2/probes8.out`). Keep the shell restriction intact. The install approval did not cover credential issuance, retagging or migration. See the road for the remaining work.

### Earlier rollout
1. Live since 2026-12-21 10:33 (bin 273a0153, release -> src-273a0153, Stop hook --hold-only, skill says Done when).
   Way back: sh dist/mediator-2/goback.sh (in the mediator-2 worktree's dist, not in git).
2. At a quiet time: restart the mission daemon, so running leads' MCP tools get the new code (it stops every lead).
3. live-3 done 13:05 (the human's yes): bin + release cb9bed94; the hold trusts WAITING: jobs. Way back: goback-3.sh.
   live-4 done 13:56: bin + release d9a4ba81 (doer rules round 3, far-hold code). Way back: goback-4.sh.
   far-install done 13:57 (the human's yes): controller restarted (systemctl --user stop its unit; mission daemon start),
   mission-setup --host vibea (settings backup on vibea). vibea2 runs no leads: install there when it does.
   tell done 13:58: transition prompt (docs/research/mediator-2/transition.md) to 10 leads, delivery by 14:13.
4. far-hold: design in docs/research/mediator-2/far-hold.md (worker far-hold.1), then build; tell the human what
   changes on vibea and vibea2 before installing. 5. doer: rules, hook and who for one doer per mission (docs/research/mediator-2/doer-rules.md), queued to the doer.
   tell: each live lead runs mission rules <key> (after live-3).
6. After a week: bun scripts/delegation.ts --since 2026-12-21T10:33:00Z and compare with the 1% baseline.

## Follow-ups (not blockers)
- The road has no state for a leg that waits on another lead's mail (app-lead-of, 12-21): the Stop hook holds such a
  turn once. A `--waits mail:<key>` or a leg state for it would let the turn end.
- Long-run "next round" message is binary-only; the plugin core prints no leg review (split older than this mission).
- A handoff page with no State: line: retire prints "has no State line".
- The goal-loop hold does not reach Codex leads (no Stop hook). Not in.
- Recall wording lost "the human reads it cold" and the list of what to show; one line brings it back.

## Traps
- mission on PATH is the live tool (no --leg until golive): test this worktree with bun cmds/mission.ts. A live "claim --leg" claims "--leg" as a path.
- Codex workers in mode auto ask for each Paseo MCP call: use auto-review.
- File-mode tests need umask 022. Tests share /tmp/mission-golden: run the full suite only when no worker runs.
