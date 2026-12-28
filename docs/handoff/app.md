# Mission app handoff · 27 December 2026 UTC

## What the app is
Mission is the app people open. Paseo runs the agents, workspaces and terminals behind it.
Open the last chat first. A mission adds one progress line and a panel for the road, asks and work. Read `CLAUDE.md`.
Mission page: `docs/missions/app.md`.

**First ten minutes.** Run `mission road mission/app --all` and `mission leg show mission/app migrate --all`.
Read each active leg the same way. Check `git status --short` and `git log --oneline -10`.
Before acting on streams, inspect their checks. `mission ledger mission/app --verify` runs and can record them. Resolve FAIL or DO first.
Private evidence paths below start at `$data/mission/evidence/app/`. Keep them out of Git.

## What is live and how to see it
Release 41 is live at `2f0f3bb9`, build `2026.12.27-1515`, since 27 December 15:16 UTC. Live folder `src-2f0f3bb9`, way back `src-5bc849bd`. Mission and Project chat use `cli-80a0f59a`.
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

**Live sweep.** From `$cache/m-live-checks/app/` use the read-only relay. Leave `YCLIENT` unset. Never use `--direct` or exercise a live write.
`EXPECTED_BUILD="$build" flock "$cache/m-browser.lock" timeout -k 10 300 bun scripts/check-41.ts`
Set `build` to the expected stamp. Both widths check Accounts and pick a linked server for a subscription, then close before adding. Keep pictures private.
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
- Q55. The door switch still needs the human’s yes.
- `migrate` waits for mission/mediator-2 to set a new time for the move to Mission's Paseo. Keep that window free of full checks.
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
- Q51 until 31 Dec — Codex doers and reviews (`gpt-6.3-astra` high, auto-review). Claude may be out until 19:00 UTC that day.
  Report a checker failure to the reporter. Switching back to Fable needs the human.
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
