# Mission app handoff · 29 December 2026 UTC

## Start here
This mission runs on Mission's own Paseo since 28 December, 16:16 UTC. The branches below are only in this repo, unless a line says live.
Do not delete a branch or its worktree under `$cache` or `.worktrees`.

Release 52 shipped at c51e0503, build 2026.12.29-1446, verified at 22:53 UTC. Both running command pins use 9024c965.
Release 51 at 94198eb5, build 0550 with both fbb524e1 pins, remains intact for rollback.
Read the road and newest doers-in-list notes. Verify the owner and subscribe before assigning work.
Doer: 8e5a09af-fa01-4b2b-b674-1a1074b9c10b (2026-12-29); second: bffe3114-c7e0-4ee7-a048-55e84fae6c35 (2026-12-31) plugin work first (the human's A to Q87), and app-overlap, app-writers, quiet-signin and quiet-push until DeepSeek is back (the human's A to ask-app-builder, 2027-01-01)
Only use m-app on branch m-app. Older branch and worker instructions below are historical.
Before each ship run git fetch then git rebase origin/main. Check the integrated candidate before shipping.
Q83 A and Q84 B are approved. The earlier sign-in trial rolled back. The separate release decisions on command-52 and role-sweep-scope-52 are both spent.
Reviewer: 3a5c0670-8293-49fb-bc9f-d14a57748a88 (2027-01-01), Codex Astra high. The human's setup for now, 2027-01-01: lead Opus, project manager Astra, builders Sonnet, reviewer Astra.
The human's 07:01 worktree rule is on the mission page. No file claims in assigned worktrees.
The Send repair passed review and the full release check. The isolated wake run delivered once to the intended recipient in 15 wake cases and one visible control. Real device background behavior remains unverified.
The first activation rolled back after the prompt check failed. The corrected verifier compares against the pinned command using the app's role settings and accounts for connection teardown separately in each case.
On the approved second activation, health and first JavaScript returned 200. Phone and desktop read-only checks passed. All four prompts matched through Settings, direct load and refresh on both devices. See release-52.ship for the evidence. Never repeat an activation to verify a ledger entry.
At 08:48 UTC the human ruled out a second account. Give the builder complete batches and review each candidate together.
Next do Q84 B in Chats, then show Q85 again using real components and the curved enter arrow on Send, then role settings. Keep the approved Q83 A question flow and pin-receipt together on the road.
Tell the reporter before the full gate. Use heavy.lock for one heavy run at a time. Never reload a long live chat.
The reviewer prompt is in `docs/missions/app.md`, "Mission app reviewer prompt". Give it with the leg, base, candidate, brief and evidence path.
**History of the lead change, completed at 07:00 UTC**
**The lead moves to Codex after release 51 is live.** The human, 02:57 UTC: "when the claude is about to be 50% of its usage, swap the role with codex. So codex to
be doer and orhcestrator, fable to be the reviewer", then "doer then be deepseek when deepseek is up on". **Limit: at 98 % of the shared Claude login's week the lead stops at a clean point, also if 51 is not live** (reporter, 05:10 UTC; it stood at 96 %).
Then the new lead finishes 51 from the table below. At 04:26 UTC an order to move at once came and was taken back:
"nvm, missed 5 hours with weekly". So the old order holds: release 51 first. The reporter says so before it starts. Commit often until then.

**How to work with a DeepSeek builder.** It runs in a box: no network, no home, no Chromium. Each command outside asks the lead; read it before you allow it.
Send the permission decision as a message too. Include the regression tests and acceptance criteria in each batch. Review the diff and evidence together.
At most two builders, until Mission's Paseo has run an hour with no pause over 60 s.
A reviewer has no verdict tool. Its verdict is its last message; write it as a note with the full SHA.

**On the live Paseo one whole-chat read stops everybody.** No find in chat, no resume or refresh of a chat, no fork, no rewind, no whole agent activity.
Use scratch servers for those. Keep live measuring runs few and note their time; count runs that fall into a stop apart.

**Live.** Release 51, `94198eb5`, build `2026.12.29-0550`, folder `src-94198eb5`, since 29 December 05:51 UTC. Before it: `src-b48676eb`.
The way back is `src-7f5288ce/app` (release 49). Proof: `release-50/`. Older release numbers below are history.
The human said yes to installing `168a4f2c` (Q82, 29 December 02:21 UTC). Mission/mediator-2 owns that install.
Tell the reporter before the full release check starts and at once with the result.

<details>
<summary>Earlier release 51 and 52 checkpoints before the Codex handoff. Use Start here for current instructions.</summary>

1. `switch-speed`, worktree `m-app-d2`, branch `mission-app/switch-speed`, doer 2, head `94198eb5` (pushed) on `168a4f2c`. This is release 51. The human:
   "The speed of switching mission is quite horrible"; every switch, phone, over 5 s, the new mission opens but stays empty.
   | Point | State |
   |---|---|
   | One ask per first visit, no wait after a return, newest 20 items first, a busy line is not cut | done |
   | Review of Astra | PASS on `24b42b0f`; later commits are tests and `tinker.graph` only, read by the lead |
   | `tinker check --no-tests` | clean on `a250984e`, 05:19 UTC |
   | Server tests, part 1 of 9 | green on `49dc0ce3`, 1288 of 1288, 04:24 UTC |
   | Browser parts 1 to 7 of 8, one at a time | green on `49dc0ce3` at the first try, 05:00 UTC; files and logs in `$cache/m-live-checks/tinker-parts.uk19Hb` |
   | Browser part 8 | red by one test that forgot to set `navigator.onLine` (the checks run on loopback only); mended in `a250984e`; green at the first try, and the join OK, 05:24 UTC |
   | Full release check | GREEN, all 11 parts, 05:27 to 05:49 UTC, `94198eb5` |
   | Ship | main and the live app are at `94198eb5` since 05:51 UTC, build `2026.12.29-0550`, health 200. Way back: `src-b48676eb`. `ship.sh --probe 94198eb5` looks again |
   | After times | `switch-speed/after-51/result.md`: fast line first visits 1.0 to 4.6 s (before 2.9 to 7.8 s, two with none). Leg closed 05:55 UTC. The rest (a long chat, 4.6 s fast, 14.3 s slow) is leg `switch-first-visit` |
   | Next command | none; this release is finished. Go on with point 2 |

   Three whole `tinker check` runs on this branch ended red at one test over its time limit, each time another one, on a box with much disk wait. Run alone they are
   green. So the check runs in parts: `switch-speed/tinker-parts.sh <full sha>` (starts at the server part again; about 15 minutes). Read its `.out`; the
   exit code is in `tinker-parts.exit`. No test, time limit or `tinker.json` may change for it. Then commit `tinker.graph` and `tinker.effects` if they changed.
   Then: tell the reporter, `bash "$cache/m-parts-gate-two.sh" "$PWD" <sha8> src-b48676eb`, GREEN and a build, push to main (fast forward, never force),
   switch the `current` link, restart `mission-app`, health 200 within 60 s, else the link goes back to `src-b48676eb`. Tell the reporter at once.
   Proof for the human: `switch-speed/run-live.sh` with `switch-speed.ts`, fast and slow, same settings as `switch-speed/0a-*.json`.
   Before, fast line: first message after 2.9 to 6.7 s. Each chat was asked two to three times; now it must be once.
2. `answer-send`, worktree `m-app`, doer 1, branch `mission-app/answer-send`, release 52. The human: "Send didn't work" on a pinned question. Cause: after a
   return the page fails calls for 0.5 to 5 s with a fault that says nothing was sent, and the reply was thrown away.
   | Point | State |
   |---|---|
   | Three findings of Astra on `869b2324` | closed up to `c4af47e9` |
   | A kept answer is lost on reload | closed, `3180c631` |
   | Two cards under one ask share the wrong pin | closed, `f4237497` |
   | 3a: the server call `question.stands` | committed, `72861478` |
   | 3b: ask it after every wait, before the send | code pushed, head `cdddf0fc`; types clean. No reviewer has read it, and the lead has not read `d06dad9b` and `cdddf0fc` |
   | Tests of 3b | not written: the server says changed while the tab has the old copy (card; text answer between note and telling; Send again that waits); the link lost again during the check; another fault of the check |
   | `tinker check --no-tests` | red on `cdddf0fc`, 22 findings left; `answer.ts` is clean, the next is `ledgers.server.ts` (575, 592). Move parts into operations of their own; no exception in `tinker.json` |
   | Whole files after 3b | not run. Browser: send-fast, pins, send-unconfirmed, any-files, same-id. Server: board, relay, genui-route |
   | pins and send-fast browser files on `cdddf0fc` | no result: the command waited for the heavy lock and the doer's tool ended it after 420 s. Start `step.sh` with test files in the background and watch its log |
   | Next command | give the order in evidence `answer-send/order-52.md` to the new doer, from step 1, second file. It uses `answer-send/step.sh`. Then rebase on main (`94198eb5`) before the full check |
   | Second review by Astra or Fable, full check, probe, ship | open |

   Order for 3b: `card-sends.ts` cardWait, `answer.ts` note and tell (tell only when `newer` is true), `sending.ts` carryWait for rows with an ask or pin. A link fault with
   nothing sent keeps waiting under the same time; another fault gives "Not sent", "Could not check the question.", and the row may go again.
   Then `woken-grid-probe.ts` on its build: all 15 sends must arrive exactly once. Delete `$cache/m-answer-send-build` after it.
</details>

3. `ask-flow-ok`, Q83 A, approved at 09:24 UTC. Build the flow in the 17 pictures in `ask-flow/pic/` after the Send repair.
   In `ask-flow-build` the app draws the choices. Own answer and Close work while choices load. Keep the sheet open until receipt and follow through on `pin-receipt`.
4. `doers-in-list`: the human chose B on 29 December, 04:24 UTC (Q84): doers in the Chats page among the other chats, newest first.
   Build it as in `doers-in-list/doers-B-light.png`, after release 52.
5. `composer-line`: vendor icon, small model name, account number as a badge on the ring at half past four. The words of the human are on the leg.
   Q85, the human at 04:53 UTC: "must use real component to show me, the intention seems write, details are not. Also, change the send button to the curved enter
   icon instead". So: new pictures from the app's real components on a branch, all states of the Send button, then Q85 again. No drawn HTML page any more, also for
   `role-settings`.
   After it `role-settings`: a page where the human sets lead, doer and reviewer (model, login) and sees which setting holds. The human's words are on
   the leg. No build before mission/mediator-2 gives the format; a phone picture for the human first.
6. `find-cost`: a find in a chat can stop all of Mission's Paseo for 48 s.

| Leg | Branch, commit | State | Next |
|---|---|---|---|
| `role-prompts` | `mission-app/role-prompts` `d3ca12e8` | Review passed | Rebase; shows real text once Q82 is installed |
| `quiet-signin`, `quiet-push` | `m-app-d2` | Built together, not on main | After release 53 is live: rebase, check again, push |
| `pin-receipt` | `mission-app/pin-receipt` `8cd23a42` | Returned with three findings | Mend inside `ask-flow-build` |
| `pi-inherited` | `mission-app/pi-inherited` `4d36c668` | Parked, not finished | After release 51. The install needs the human's yes |
| `term-late-word` | none | Findings are on the leg | Later |
| `move-account` | `mission-app/move-agent-page` `6bad29bd` | On hold | Waits for the accounts design of mission/mediator-2 |
| `cf-oauth` | `mission-app/cf-oauth` `0ce009ce` | Returned with three findings | On hold for the same design, then round 6 |

`quiet-marks`, `send-guard` and `term-word` are live in release 50. They only wait for a doer's note before they close.

**Accounts, decided by the human on 29 December.** CLIProxyAPI proxies the logins. Accounts are central in Mission, with a layer for each
mission and role. mission/mediator-2 designs it first. Start no new design work on the Accounts page before that.

**One heavy run at a time on the whole box.** Take `$data/mission/heavy.lock` first, cap memory at 16 GB, and start nothing with
less than 12 GB free. At most one job of each mission waits in its line. The browser lock goes inside it. Keep scratch files out of every worktree, also out of `dist/`.

**Briefs and open findings.** Read the last part of each file first.
- `move-account/brief-3.md`: "Change to 'not known'" and "Fix round 4". Three findings on `4c357952`: the guard forgets a mission
  that the board drops, an agent that becomes a doer during the check still moves, an old warning hides an open move.
  The draft covers all three and is not reviewed. The move command of mission/mediator-2 joined main with `c37d5922`.
  Take its answers from there and renew `app/tests/fixtures/move-answers.json`. The page does not go live before that command.
- `term-word/brief-3.md`: live in release 50. Its last part says when the leg is good enough. Closed by round 6: three findings on `fdef2f84`: a word that
  never ends blocks later keys, an Enter runs after a drop, a cancel gives back a Ctrl that was switched off.
  A real phone keyboard is not proven. The human can try `term-word/review-5/phone.md`.
- `cf-oauth/brief-4.md`: "Fix round 6", rules 10 to 12. Three findings on `0ce009ce`: a lost reply leaves an unknown approval,
  an old "I checked it" clears a newer warning, the page says Works after a cut-off renewal. Q62 = A: website rights only.
  Fakes only. It changes door files, so mission/mediator-2 must look at it again before it is joined.
- Notes of the old workers: `handover-058c084/result.md` and `handover-4d9bbb9/doer-5/README.md`.

**Q63 trial ended on 29 December.** The human approved one timed switch on 94198eb5 and confirmed chat and live replies.
Cloudflare remained unconfirmed. No keep decision arrived in time. The switch rolled back at 09:30:30 UTC.
Read `proxy-door` before proposing another window. Any new switch needs fresh approval.

**The tally of old legs.** On 28 December a note reopened 401 done legs by mistake. A leg goes back to done only when its commit is in
the live build **and** an old proof is named: a test run, a live check or the human's words. No proof: it stays open.
About 100 are still open. Work them in small groups, never all at once. Lists and scripts: `recheck-144919/`.
Never start a note with "decided: mission changed" for a change of staff. That is what reopened them.

**Known traps.** The old lead had no doer tools, so the stop hook said "No doer runs" while they ran. Check that the new lead has
`mission_doer` before it plans work. After two returns of one leg, mend the brief before the next round.

## What the app is
Mission is the app people open. Paseo runs the agents, workspaces and terminals behind it.
Open the last chat first. A mission adds one progress line and a panel for the road, asks and work. Read `CLAUDE.md`.
Mission page: `docs/missions/app.md`.

**First ten minutes.** Run `mission road mission/app --all` and `mission leg show mission/app migrate --all`.
Read each active leg the same way. Check `git status --short` and `git log --oneline -10`.
Before acting on streams, inspect their checks. `mission ledger mission/app --verify` runs and can record them. Resolve FAIL or DO first.
Private evidence paths below start at `$data/mission/evidence/app/`. Keep them out of Git.

## What is live and how to see it
Release 50 is live; commit, build and folder are under "Start here". Mission and Project chat use the pinned command.
New mission shows what a linked server lacks under **Paseo server**. Use **Check again**. Home stays advisory. A real check can fetch or leave a workspace. Stored sign-ins can be stale.
**Check a move** appears only on a machine with a second login of the same kind. It checks a lead’s move without making it.

**For new work** sets model, effort and permission for new work only. **When tokens run out** edits rotation.
Accounts warns within 14 days of a known GitHub or Cloudflare expiry. Check unseen servers before replacing logins.
Accounts shows a sign-in link without a terminal. Paste Claude’s returned code in the field. Enter Codex’s code on its site.
Chat keeps unsent words per server and agent in the tab across reloads. Sent and cleared words stay gone. Reattach files and pictures.
The idle check alone opens a separate link for work outside projects. It rereads agents after queues, then closes the link.
An idle scheduled heartbeat is fine. Unknown activity holds the update and the Updates sheet says why.
Accounts names the servers that need sign-in. Only Claude and Codex usage proves sign-in. Stale balances fade.
Tap or click an HTTP(S) link in a terminal to open it. A different host in the label prompts for confirmation. Test taps only with fakes.
The Updates sheet names the cause of a failed update when known, without showing installer output. Use **Check now** to retry.
To roll back, restore the previous app folder, keep both pins, restart and verify.
Add a Claude or Codex subscription on a linked server by link and code. It stays off until that server’s CLI confirms sign-in. Resume or remove an unfinished one.
```sh
data=$(systemd-path user-shared)
cache=$(systemd-path user-state-cache)
root=$data/mission-app
previous=$(readlink -f "$root/current")
git -C "$previous" rev-parse --short=8 HEAD
grep -o 'mission-build[^>]*' "$previous/dist/client/index.html"
systemctl --user is-active mission-app
```

Compare the stamp with Settings → Version in a fresh tab. Health shows the template version. Test Accounts reads in production mode and exclude preview code from the build.

## Release an app revision
1. Give a registered doer a clean worktree off current main. Use Bun 1.5 as below. Test with fakes, red first.
   Merge reviewed work into a separate release branch. Run nearby tests and the checks below.
   Before READY, run every browser test that opens a page you changed.
   Have the Codex checker read the diff. Fix blockers and review the resulting tip.
2. Fetch origin, reconcile main and scan **all outgoing commits**, including messages, for private data.
   Check `git diff --check origin/main...HEAD` too. Never publish machine names, paths identifying users,
   addresses, identities, credentials, live screenshots or raw logs. Keep the scan result with the release.
3. Save `previous` as above. From the clean release root set the following in the same shell.
   The last argument to the check is the live **folder name** such as `src-2f0f3bb9`.

   ```sh
   export PATH="$data/vite-plus/package_manager/bun/1.5.0/bun/bin:$PATH"
   tree=$PWD
   sha=$(git rev-parse --short=8 HEAD)
   sourceDir=$(basename "$(dirname "$previous")")
   target=$root/src-$sha/app
   ```

4. Stop if the target is live or `previous` changed. If the target exists, verify its commit and clean tree.
   Run the two-machine check below once. It calls `m-stage.sh` on green. The build uses a detached worktree,
   copies the live `mission-cli.env` to keep the command pin and builds a fresh Bun 1.5 AOT binary.
   For a command change, verify the installed commit and digest before updating both pins. See `release-36/pin.md`.
   Require all 11 parts, `tinker check: OK`, `build exit 0`, matching SHA and a fresh stamp.
   In `$cache/m-stage-$sha/build.log` require health and first script both 200. The last Git command can mask a failed build.
5. Check main and the candidate again. Publish only the tested tip by an authorized fast-forward
   (`git push origin HEAD:main`). If main moved ahead, integrate and check again. Never force.
   The check leaves the service alone. Reconfirm `readlink -f "$root/current"` still gives the saved `previous`.
   Run `ln -sfn "$target" "$root/current" && systemctl --user restart mission-app`.
6. Check health, stamp and service again without overwriting `previous`. Sweep phone and desktop chat and changed screens.
   If broken, run `ln -sfn "$previous" "$root/current" && systemctl --user restart mission-app` and verify again.
   Leave the command, controller, daemon and provider settings alone. Keep the previous build available.
7. Record UTC time, SHA, build, checks, scan, previous target, what you saw and what remains unproved
   on the release leg and in private evidence. Use `release-40/result.md` as the example.

## How to check
Use Bun 1.5 as above. Prepare dependencies with `bun install --frozen-lockfile` in the root and then `app/`.
Run `bun run typecheck`, `bun --bun vp lint` and `node_modules/.bin/tinker check --no-tests` in both.
Regenerate graphs only with `node_modules/.bin/tinker graph --write` in app then root.
Only `node_modules/.bin/tinker check --write` in app writes `app/tinker.effects`. Check `bun run stamp --check` at root.
Run browser tests one at a time from `app/` under `flock "$cache/m-browser.lock" timeout -k 10 300`.

**Full release check.** Run from the clean release root with the variables above.
The runner locks the worktree and each browser itself. An outer browser lock can deadlock it.

```sh
bash "$cache/m-parts-gate-two.sh" "$tree" "$sha" "$sourceDir"
```

`PARTS_HOST` selects one online link by exact label. The script has a private default.
The peer gets a Git snapshot. Tests must load without ignored build files. Home runs static checks.
The home static part also runs `bun test test/tla.test.ts` because the root host-list proof plants faults in `app/src/paseo/hosts.ts`.
The two machines share the server tests and eight browser shards. Home verifies that each test file ran exactly once
and joins the traces before staging. Check the log to see which machine ran each part.
Check `$cache/m-parts-two-$sha/gate-*/run.log` and each part’s `output.log`. A local failure gets one retry.
Home takes over if the peer is busy or unreachable. A peer test failure stays red even if home passes.
For a peer trial only, replace the last argument with `--trial`. It runs static, server and browser shard 1 only.

**What a restart of the app does to work in flight.** `bun run smoke:overlap` at the root (about 6 minutes, after `bun run build` and the
client and server builds in `app/`; `MISSION_DAEMON_SERVER` names a folder with the pinned Paseo server). It cuts real sends, answers and
plugin calls at known frames and stops the built server by SIGTERM and SIGKILL, in a network namespace with no way out. It compares
each case with what is known, so a mended fault shows as a difference: change its `want` with the mend. Known on 1 January:
- Nothing came twice by itself. A plugin's plain call has no id, so a second press after a lost answer runs it twice.
- SIGTERM waits for calls already on their way to Paseo. With a Paseo that does not answer it waited past 25 s.
- A message pressed while the app stops is not delivered. The chat says so and keeps Send again.
- An answer can stay half done: on the leg, and the lead not told. Only the opened question says so; **Try again** mends it.
- An answer pressed with the link down does not wait for it. `answer.ts` and `question-stands.ts` ask `bridge.api.fault.is`
  about a fault of `board.api`, which is always no.
- A plugin's watch ends at a restart and is not opened again by the relay.

**Does a quiet turn stay quiet.** `bun run smoke:quiet` at the root, after the same builds and with the same `MISSION_DAEMON_SERVER`. A scripted
lead on a real scratch Paseo ends its turns quiet, plain, asking, failing and with a permission. It counts the push notes and reads the Agents page.
- The server decides when a run ends (`app/src/paseo/turn-end.server.ts`): it reads that run's lines and asks `quietRules`. A quiet end sends no
  push and raises no "waits on you". A run it cannot read, or reads for more than 10 s or 540 lines, is told.
- While no turn of an agent is judged, the read goes back to the human's last message. Such an agent can be told once for what the human has
  already read; after that only its new turns are judged.
- The marks it keeps are in `turn-ends.json`, so a restart does not raise them again. A turn that ends while the app is down shows as waiting.
- Nothing in this app marks an agent as read. An older mark stays until another Paseo client or the next turn a person starts clears it.
- The workspace dots keep Paseo's own sum: a quiet end can still show there.

**Live sweep.** From `$cache/m-live-checks/app/` use the read-only relay. Leave `YCLIENT` unset. Never use `--direct` or exercise a live write.
`EXPECTED_BUILD="$build" flock "$cache/m-browser.lock" timeout -k 10 300 bun scripts/check-49.ts`
Set `build` to the expected stamp. If no bench file names the address, set `SWEEP_URL` from the port that the MainPID of `mission-app` listens on. Never print it. Both widths check Accounts and pick a linked server for a subscription, then close before adding. Keep pictures private.
Switching tools by hand shows **Next message** with the tool and permission by the chat box. If no safe mode fits, Send waits for your choice.

## How the parts fit
- After 150 ms the splash and pending routes show shapes from `app/src/shell/loading.tsx`. Vite builds the static bars
  from `app/src/shell/places.tsx`. If the app takes ten seconds to open, Reload appears. A late page still takes over.
- Chat reserves space for the time, Copy and Fork. They appear together when the reply finishes. Failed sends can still be copied.
- The board reads ledgers. Lifecycle actions run the Mission command through `app/src/board/lifecycle.server.ts`.
  The road fence parses CLI output. Keep `app/src/components/road-fence.tsx` in sync with `server/core/ledger-cmds.ts`.
- Each app server needs a unique Paseo client identity or a probe can resume the live session.
  Browser plugins use `app/src/paseo/relay.ts` and the server's allowed calls. Keep daemon code out of the page.
  Home reconnects itself. A lost linked route ends the follow, so the page must subscribe again.
- The ledger names the host. Use `leadOf` across home and linked agents. A closed lead can wake.
  Unknown reachability cannot justify Start. Multiple leads block sends, starts and retire.
  A lost creation reply can mean a lead exists. Reconcile before retrying. Sending to a running agent steers it.
- Embedded Paseo 0.22.3 uses the private owner socket. The old link reads its credential once.
  Coordinate rollback with mediator-2. A return to a password-protected older daemon needs an app restart.
  Restoring an old database loses newer work. Preserve provider settings and the matching command and client pins.

## Traps that cost time
- Use a separate worktree. Scratch probes and spare bundles inside the tree enter checks. Avoid whole-file auto-fixes.
  Browser files share local storage. Isolate it. Run one browser at a time on each machine. Record flaky retries.
- Route loaders also run on hover and touch. Reserve space before data arrives. Keep lazy imports out of startup.
  Use Tinker cells for UI state. A keyed resource writing a cell during construction can delay first paint.
  A server scope resolves a plain data cell to its value. A missing new RPC can mean the dev server needs a restart.
- Keep page writes batched with `setMany`. Repeated keyed writes copy the growing map.
  A bottom sheet height needs the same `data-[side=bottom]` variant as the default.
  Create terminals by workspace. An exited terminal vanishes, so the shell waits after printing the exit mark.
- Two daemons can share a label or machine. Check for a mismatch between metadata and labels before retrying refused doer controls.

## Open work by leg
- The Q63 trial ended. See `proxy-door` for the rollback checks.
- `migrate`: the move of this mission has the human's yes since 28 December, 16:09 UTC. Keep full checks out of a move.
  Recheck `move/steps-1-4.md` against branches, worktrees, schedules and shared workspaces. See `move/legs.md` for owners.
  Protect unrelated chats. Scan and back up outstanding branches with authorization. Keep doer worktrees.
  The old lead must end unregistered doers and checkers by hand. Retire misses them.
  Private identities and prior staffing are in `handoff-12-27.md`. Confirm registration on the new lead.
- For `b-small` read `small-32/list.md`. Get a fresh trace before reopening a phone shift or `b-reconnect`.
- `eng-upd-roll` — **Roll when idle** is on for one linked server only. Home and all other links are off.
  To switch it off, remove the `APP_UPDATE_ROLL` drop-in, run `systemctl --user daemon-reload`, then `systemctl --user restart mission-app`.
  Check daily failures and shared installs before widening. See `app/README.md` and `eng-upd-roll/plan.md`.
  Require a successful home turn on the new version. Check idle twice five minutes apart, then refresh latest.
  A failed rollout stays stopped across restarts. Only **Check now** can clear it after version and model checks.
  `eng-upd-verify` needs the catalog and an approved remote launch on each host. Keep `APP_TOKEN_PROBES=1` live-only.
- `services-accounts` still needs a project’s GitHub push choice. Today Git can
  follow the machine’s active login. Check extra options under `eng-harness`. The lead dropped `paseo-import`.
- See `docs/handoff/plugin-paseo.md` and `move/legs.md` for `p-isolation`, `p-b-move`, `p-recover` and `p-smoke`.
  Get separate approvals for `p-iso-switch`, `p-proof` and `p-ask-switch`. Run `p-live-panel` after the approved switch.

## What waits for mission/mediator-2
- Coordinate root work and installs with mission/mediator-2. Keep `540a981e` frozen. See `docs/handoff/mediator-2.md`.
- For `cloudflare-use`, verify that local leads and doers use the project’s choice in Accounts.
- Separate role settings become editable as the controller advertises each field in `roleDefaults`.
  `model-map`, `default-claude-usage` and `iso-creds` need controller or daemon support.
- `tinker-059` is done. The app and root both use 0.59.0 on main as of `8dd6592f`.
  Check `hook-aot` and `b-idle-compact-tk`. For `b-codex-switch` never run both watchers in active mode.
  `b-place-live` waits for launch proof. `first-doer-v1` displays what the controller starts.
- For `move-account` and `move-machine`, the controller moves work. The app must not copy secrets.
  See `machine-ready/plan.md` and `move-check/plan.md`.

## What the human decided
- Q54 = B. Mission picks the eligible account with the most room. The role settings have no account picker.
- Ship each checked app revision. Keep the phone quiet, fast and stable. Load ahead, pause hidden tabs,
  show device times and put detail one tap away. Q40 (`client-live`) was unpinned. Leave `APP_LEAD_PICTURES` off and do not re-ask.
- Staff since 28 December: see "Start here". It replaces Q51. Report a checker failure to the reporter.
  The lead plans, reviews, records READY and reports. `quality` requests at most three blockers. See `one-team-doer`.
- Q50 uses real Mission settings. Never print them or use them in tests. Q38 chose same kind first, move at once,
  stay. Defaults are most room in the list, finish this turn, stay. Pick GitHub and Cloudflare by project.
  Roll tested updates when idle, preserve work and allow rollback per machine. Never auto-update home.

### Original approvals and limits
Keep CLI names, output and ledger compatibility. Each yes applies only to that step. `mission term --name` takes a title.
```text
- Tinker 0.45.0 (12-13, 6f6c5a2; the human: "Update to tinker latest"): app/ only; the repo root (the mission CLI)
  moved too on 12-13 (71da395, the human's yes; notes in docs/handoff/bin.md). 0.45.0's tinker/module: an import() in a unit body goes in its own lazy module that takes
  […]
- Terminals (12-14, leg sudo-term; the human: "Just be terminal like paseo provided, sudo is just a case"): a
  workspace's row and its mission space link to /workspaces/<id>/terminals; /terminals/<id>?space=<ws> opens one live
  in xterm (src/paseo/terminals.ts, terminal-screen.tsx) through the server's link: terminal.follow streams the
  daemon's bytes as base64, terminal.input sends keys and the size; a key bar has Esc, Tab, ^C, ^D, arrows (1af0da5).
  `mission term [--name] [--wait <min>] -- <cmd>` (src/mission/term.ts, 86e8400) opens one in the lead's workspace,
  puts {id, workspace, name} in the lead's metadata "terminal" while it waits, reads the exit code from a mark line
  and prints the screen's text. The server reads that metadata into the agent; the push sends one note per new
  terminal, and the lead's chat and /asks show a link (1d6ff65). mission term is live only when ~/.local/bin/mission
  is rebuilt (Duke's yes; with mission/embed's switch).
Retired 12-22 by the human's word (mission/work-hub ask-queue): the Queue screen, its server, term-watch and term-read are
gone since 5743704d. Approvals are ask legs, shown on /asks; work between missions goes by mission send.
- aot-stable: AOT live 11:27 (39fb7d5, build 1122; the human 10:37: a reversible step goes ahead). Build:
  […]
[Account heartbeat checks] The
  server side goes live with the next mission bin install (`~/.local/bin`, Duke's yes). `mission start` (home and
  --host) skips an account a heartbeat found out too (aedf415b: heartbeatOuts in src/mission/accounts.ts; a port of
  several daemons names a workspace's owner with workspaceHost; the daemon beside the home is not checked).
Switch, at an idle moment (Duke's rule B: no lead mid-turn; provider settings are carried over by start):
- mission/plugin-paseo lands b-cut, then migrate in small parts (the human's yes, 12-23; no deploy), writes
  `docs/handoff/plugin-paseo.md` and frees its claims. Then its live legs come here.
- New words for `mission move`, the human's yes, 2026-12-28 (Q59): "Q59 move an agent to another account: A, build the
  new mission move words." It covers `--part`, `--to`, `--check-id`, `--status` and `--check` for a doer, as in
  `docs/research/move-account.md`. It is for the build only: an install and a live move each need their own yes.
- A yes the human gave for one step moves with that step only. The switch on real hosts (ask-switch, iso-switch) still
  needs its own yes.
```
