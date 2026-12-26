# Mission app handoff · 26 December 2026 UTC

## What the app is
Mission is the app people open. Paseo runs the agents, workspaces and terminals behind it.
Open the last chat first. A mission adds one progress line and a panel for the road, asks and work.
We also took over the live sweep and bug list from mission/bugee and the plugin work from mission/plugin-paseo.
Read `CLAUDE.md` and `docs/missions/app.md` for the contract. The road has newer staffing and Accounts decisions.

**First ten minutes.** Run `mission road mission/app --all` and `mission leg show mission/app migrate --all`.
Read each active leg the same way. Check `git status --short` and `git log --oneline -10`.
Before acting on streams, inspect their checks. `mission ledger mission/app --verify` runs and can record them. Resolve FAIL or DO first.
Private notes below are relative to `~/.local/share/mission/evidence/app/`. Keep them out of Git.

## What is live and how to see it
Release 30 is live and on main at 14:55 UTC, `f849a0ae`, build `2026.12.26-1415`.
Its way back is `src-4ee87feb/app`. See `release-30/result.md`. Cloudflare wrongly asks for sign-in.
Release 31 (`8dc5b61d`) entered the first two-machine check at 14:48 with that fix and token strategy.
Check `mission leg show mission/app release-31 --all` before assuming it shipped.

```sh
root=$HOME/.local/share/mission-app
previous=$(readlink -f "$root/current")
git -C "$previous" rev-parse --short=8 HEAD
grep -o 'mission-build[^>]*' "$previous/dist/client/index.html"
systemctl --user is-active mission-app
```

Compare that stamp with Settings → Version in a fresh tab. A cached tab can show an older build.
Confirm the service health check passes. Its base version belongs to the template.
Test every new Accounts read with the production settings used in the release 31 tests.

## Release an app revision
1. Give a registered doer a clean worktree off current main. Use Bun 1.5 as below. Test with fakes, red first.
   Merge reviewed work into a separate release branch. Run nearby tests and the checks below.
   Have the Codex checker read the diff. Fix blockers and review the resulting tip.
2. Fetch origin, reconcile main and scan **all outgoing commits**, including messages, for private data.
   Check `git diff --check origin/main...HEAD` too. Never publish machine names, paths identifying users,
   addresses, identities, credentials, live screenshots or raw logs. Keep the scan result with the release.
3. Save `previous` as above. From the clean release root set the following in the same shell.
   The last argument to the check is the live **folder name** such as `src-f849a0ae`.

   ```sh
   export PATH="$HOME/.local/share/vite-plus/package_manager/bun/1.5.0/bun/bin:$PATH"
   tree=$PWD
   sha=$(git rev-parse --short=8 HEAD)
   sourceDir=$(basename "$(dirname "$previous")")
   target=$root/src-$sha/app
   ```

4. Stop if the target is live or `previous` changed. If the target exists, verify its commit and clean tree.
   Run **one** full check below. On green, `~/.cache/m-stage.sh` builds in a detached worktree,
   copies the live `mission-cli.env` to keep the command pin, removes the target dist and builds Bun 1.5 AOT.
   Require all 11 parts, `tinker check: OK`, `build exit 0`, matching SHA and a fresh stamp.
   Check `~/.cache/m-stage-$sha/build.log` for health and first script both 200. The last Git command can mask a failed build.
5. Check main and the candidate again. Publish only the tested tip by an authorized fast-forward
   (`git push origin HEAD:main`). If main moved ahead, integrate and check again. Never force.
   The check leaves the service alone. Reconfirm `readlink -f "$root/current"` still gives the saved `previous`.
   Run `ln -sfn "$target" "$root/current" && systemctl --user restart mission-app`.
6. Check health, stamp and service again without overwriting `previous`. Sweep phone and desktop chat and changed screens.
   If broken, run `ln -sfn "$previous" "$root/current" && systemctl --user restart mission-app` and verify again.
   Leave the command, controller, daemon and provider settings alone. Keep the previous build available.
7. Record UTC time, SHA, build, checks, scan, previous target, what you saw and what remains unproved
   on the release leg and in private evidence. Use `release-30/result.md` as the example.
   `release-26/result.md` predates the switch to real Mission settings. Its staging copy is obsolete.

## Check one machine or two
Prepare dependencies with `bun install --frozen-lockfile` in the root and then `app/`. Use the PATH above.
Run `bun run typecheck`, `bun --bun vp lint` and `node_modules/.bin/tinker check --no-tests` in both.
Regenerate graphs only with `node_modules/.bin/tinker graph --write` in app then root.
Only `node_modules/.bin/tinker check --write` in app writes `app/tinker.effects`. Check `bun run stamp --check` at root.
For a small change, run only relevant tests before the full check. Examples from `app/` follow.

```sh
bun --bun vp test run --project server tests/server.test.ts
flock ~/.cache/m-browser.lock timeout -k 10 300 node node_modules/.bin/vp test run --project browser tests/browser/token-strategy.test.tsx
```

**One machine.** Hold the browser lock around the whole runner from the release root.
`flock ~/.cache/m-browser.lock bash ~/.cache/m-parts-gate-mem.sh "$tree" "$sha" "$sourceDir"`
It runs static checks, server tests, eight isolated browser shards and a final trace check.
The last part reuses the tests’ exits, reads and effects. A red part gets one retry.
Save the logs in `~/.cache/m-parts-$sha/` before repeating a run. It clears that folder.

**Two machines.** The runner takes its own locks. An outer browser lock can deadlock it.
`bash ~/.cache/m-parts-gate-two.sh "$tree" "$sha" "$sourceDir"`
`PARTS_HOST` selects one online link by exact label. The script has a private default.
It sends a Git snapshot, checks the peer environment and checksums, then joins the results at home.
Busy or unreachable peers leave work here. A hard failure there stays red even if it passes here.
See `~/.cache/m-parts-two-$sha/gate-*/run.log`. Replace the last argument with `--trial` for only
static, server and browser shard 1 on the peer. No trace or build in a trial. See `f-offload/trial.md`.

**Live sweep.** Use the read-only relay in `~/.cache/m-live-checks/app/scripts/check-30.ts`.
Keep the sweep settings and its output private. Leave `YCLIENT` unset.
From `~/.cache/m-live-checks/app/` run `DEVICE=phone THEME=light flock ~/.cache/m-browser.lock timeout -k 10 300 bun scripts/check-30.ts`.
Repeat with `DEVICE=desktop`. Inspect the pictures, dropped calls and page errors even on exit 0.
Adapt the route checks to the release. Keep the relay and use `scripts/check-29.ts` there for diagram gestures.
Keep console output private. Never use `--direct` or exercise a live write. These are separate test tabs.

## How the parts fit
- The board reads ledgers. Lifecycle actions run the Mission command through `app/src/board/lifecycle.server.ts`.
  Check which command `APP_MISSION_BIN` selects. A new app build can still call an older command.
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
  Browser files share local storage. Isolate stored state and reproduce failures with a bare environment.
  Use Playwright from app. Keep one browser run per machine. Record a flaky retry even when it goes green.
- Route loaders also run on hover and touch. Reserve space before data arrives. Keep lazy imports out of startup.
  Use Tinker cells for UI state. A keyed resource writing a cell during construction can delay first paint.
  A server scope resolves a plain data cell to its value. A missing new RPC can mean the dev server needs a restart.
- Keep page writes batched with `setMany`. Repeated keyed writes copy the growing map.
  A bottom sheet height needs the same `data-[side=bottom]` variant as the default.
  Create terminals by workspace. An exited terminal vanishes, so the shell waits after printing the exit mark.
- A label alone cannot prove identity. Two daemons can share a machine or label.
  The command can refuse doer controls when metadata and labels disagree. Check before retrying.

## Open work by leg
- **`migrate` and `move-check` first.** Move to Mission's Paseo on 27 Dec, 05:00–08:00 UTC.
  Before retiring, get this handoff onto main with release 32. Keep the move window free of full checks.
  Recheck `move/steps-1-4.md` against current branches, worktrees, schedules and shared workspaces.
  Protect unrelated chats. Scan and back up outstanding branches with authorization. Keep doer worktrees.
  The old lead must end its two unregistered Codex doers and checker by hand. Retire misses them.
  Private identities and prior staffing are in `handoff-12-26.md`. Confirm registration on the new lead.
- `release-31`, `f-offload`, `cloudflare-keys`, `token-strategy` — verify the first split check and both reads
  behind the proxy. For release 32 take `mission-app/feed-slow`. Under `b-small`, `cf88f856` guards
  the existing bulk write in `27d076b5`. See `docs/handoff/bugee.md` for the other small items.
- proxy-door follows release 31. Read the leg. It needs the human's yes.
- `eng-upd-roll` — `APP_UPDATE_ROLL` is off. Check the next daily failure reasons. Pilot one link per
  `app/README.md` and `eng-upd-roll/plan.md`. Check for shared installs before widening.
  After seeing the version at home, require a new successful turn. Check idle twice five minutes apart, then refresh latest.
  A failed rollout stays stopped across restarts. Only **Check now** can clear it after version and model checks.
  `eng-upd-verify` needs the catalog and an approved remote launch on each host. Keep `APP_TOKEN_PROBES=1` live-only.
- `eng-harness`, `eng-services`, `services-accounts`, `model-map`, `default-claude-usage` and `iso-creds` remain.
  `role-defaults` awaits Q54 (`ask-role-defaults`, `role-defaults/plan.md`) and config fields from mediator-2.
  `paseo-import` is deferred. See `paseo-import/plan.md`. Check `b-reconnect` without taking pictures of the human's tab.
- See `docs/handoff/plugin-paseo.md` for `p-isolation`, `p-b-move`, `p-smoke`, `p-proof` and `p-ask-switch`.
  Review `p-recover` separately. Get approval for `p-iso-switch`. Run `p-live-panel` only after the approved switch.

## What waits for mission/mediator-2
- Coordinate root work and any command, controller or daemon install. Verify the installed revision before closing
  `one-lead`, `dead-host-retire` and `old-print`. Keep `540a981e` frozen. See `docs/handoff/mediator-2.md`.
  `cloudflare-use` is handed over at `9bfa445c`. The app's key page alone cannot give a project command access.
- `tinker-059` — app 0.59.0, root 0.58.1. Coordinate root `47d96164` after 27 Dec 10:00 UTC.
  Check `upgrade-all`, `hook-aot` and `b-idle-compact-tk`. For `b-codex-switch` never run both watchers in active mode.
  `b-place-live` waits for launch proof. `first-doer-v1` displays what the controller starts.
- `mission-on-hosts` and `machine-ready` wait for their project checks and provisioning.
  Show missing or unknown items under the chosen server and say “stored” for a sign-in.
  See `machine-ready/plan.md` and `../mediator-2/host-ready-design.md`. Follow `move-check` with
  `move-account` then `move-machine`. The controller moves work. The app must not copy secrets.

## What the human decided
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
- A yes the human gave for one step moves with that step only. The switch on real hosts (ask-switch, iso-switch) still
  needs its own yes.
```
