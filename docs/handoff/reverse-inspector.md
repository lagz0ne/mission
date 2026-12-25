# Mission: reverse-inspector

Lead: 4669db5 (generation 1). Accepted: 2026-12-22 05:1x, the human: "those not in needed. move fast" (the three Not in
items are in). The ask (12-22): "send reverse command to client, ask client to answer ... we don't even need to wait for
metrics to get moved on".
Mode: solo (2026-12-22).

## Mission
A lead asks a live Mission tab what is on its screen now, over the socket the tab holds, and reads the answer in seconds.

## Done when
- `screen` ask: a live tab answers with the elements in its view: role, name, text, box, plus focus, open dialogs, scroll.
- `look` ask with a CSS selector: a live tab answers with each match's box, key styles, and what covers its centre.
- `errors` ask: a live tab answers with its last 50 errors (window error, unhandled rejection, console.error/warn) since load.
- `picture` ask: a live tab answers with a PNG of its view (or of one selector); the server keeps it as a file.
- Acts to one tab: click, type, key, scroll, go, reload change the live tab as a person would. An act to every tab is refused.
- The Paseo plugin panel (client/panel.tsx) answers the same reads.
- `cd app && bun run check:plain` says `tinker check: OK`, with a test that reaches each new ask's exits.

## Not in
- An exact paint of the screen: the picture is a copy of the view, drawn by a Chrome on the server, not the browser's pixels.
  Back when a bug needs real pixels (then: getDisplayMedia, with the human's yes in the tab).
- Code sent to the tab. See Must not.

## Must not
- The tab runs no code the server sends (no eval). Asks and acts stay a fixed list. Only the human lifts it.
- An act never goes to every tab ("*"): the server refuses it and the tab skips it.
- A password field's value never leaves the tab (screen shows dots).
- The ask stays on this machine: the 0600 unix socket only, nothing on the public origin.
- The start budget stays: the new collectors load with tab.ts, 2 s after the start. The error keeper is the one
  exception: a small capsule at start (src/inspect/errors.ts), so early errors are kept.
- The tab never draws a picture (12-25, the human: "the current 8s hang the whole browser"). It writes down its view in
  small pieces (src/inspect/copy.ts), and the server draws that (src/inspect/draw.server.ts).
- A lead takes no picture unless the human allows it (12-25): the server's setting `APP_LEAD_PICTURES=1`, off by default.
  Off: the ask gives the facts and a line that says why. On: the tab shows a note for each picture, and the note is in
  no picture. "Show the lead" is the human's own act and works in both cases.
- The old asks (where, storage, worker, scope, react, memory) answer as now.

## Verify
- Tests: `cd app && bun run check:plain` -> `tinker check: OK`.
- Live, after the release (a tab must be open): `S=$XDG_RUNTIME_DIR/mission-app/inspect.sock`, then
  `curl -s --unix-socket $S -H 'content-type: application/json' -d '{"what":"screen"}' http://inspect/ask | jq`.
  A pass: `kind: answered` and a body with elements. Today an old tab says `unknown: this tab cannot answer screen`.

# Handoff: reverse-inspector

Written 2026-12-22 by 4669db5. Repo: this repo. Mission page: the top of this file.
Leads so far: 4669db5. Do not resume it.

## Goal
Read and drive a live Mission tab over the socket it holds: screen, look, errors, picture, acts; then the Paseo panel.

## Done
- Found 12-22: reverse inspection is live since 12-13 (e32628c, app/src/inspect). Asks then: where, storage, worker,
  scope, react, memory. A curl `where` on the live socket answered from the human's tab at 05:03 UTC.
- 876a5079 + a fix commit: screen, look, errors, picture, click, type, key, scroll, go, reload (app/src/inspect/tab.ts,
  errors.ts, inspect.server.ts). Codex cross-review: 10 found; fixed password values, "*" acts in the tab, a throwing
  console wrapper, key on a missed selector, pictures from non-picture asks. Kept as risks below. On main as
  29c0cf43 + 9228968b.
- 855a6689 + 1d7bb85f: the Paseo panel answers where, state, screen (server/inspect.ts, client/inspect.ts). Codex
  review: 6 found, all fixed (a bare-number path, a non-socket file, chmod failure, forged answers, randomUUID, filter).
- Live 12-22 10:52: the 5 app checks (screen, look, errors, picture, acts) pass on the human's phone tab, on the
  release src-c515f51 (holds 9228968b); streams closed with the check ok at close. The first two rounds failed while the
  phone tab slept between asks: a sleeping tab answers nothing, so keep it in front.
- 845ff688 + 58e7bd15 (asked by plugin-paseo): test/client-imports.test.ts fails when the client entry reaches
  server/, type imports too. Paseo 0.22.3 refuses such a plugin install (client/inspect.ts:6 did; plugin-paseo fixed it).

## In flight
Nothing. panel.x moved to mission/plugin-paseo (12-23, the human's yes via mission/app): they run its live check after their switch-over.

## Next steps
None here. The human retires the mission: `mission retire mission/reverse-inspector`.

## Waiting on the human
- The retire. The panel live check is on mission/plugin-paseo's road; legs live-panel and plugin-switch are cut.

## Traps
- `vp fmt` wraps at 100, the repo is at 120: do not run it on whole files (it rewraps old code).
- Browser tests need test.sh's own loopback: `unshare --user --map-current-user --net --keep-caps sh -ec 'ip link set lo
  up; exec node node_modules/.bin/vp test run --project browser <file>'`. Plain runs fail to reach Chromium.
- A full `bunx tinker check --write` takes 18-22 min on this box; hold-grow can flake under load (passes alone).
- Risks kept (all tabs are the human's own, signed in): every tab sees every ask (a typed text too); an answer is
  matched by id only; screen selectors can repeat (tag.class); acts carry no expiry.
- `bun scripts/inspect.ts` needs `bun install` at the repo root and in app/ (one-core.ts reads root node_modules).
  curl on the socket needs nothing.
- A tab on an old build answers `unknown` for a new ask. Reload the tab after the release.

## How
- Codex review while plain `codex` is logged out: `CODEX_HOME=$HOME/.local/share/mission/profiles/codex-mission codex exec
  --sandbox read-only "<prompt>"` (mission/app does the same).
- Panel: the same POST to `$XDG_RUNTIME_DIR/mission-plugin/inspect.sock` (what: where|state|screen, panel: id|*).
- Ask (`bun scripts/inspect.ts <what> [filter] [--tab id] [--text t]` in app/ does the same; a picture waits 10 s,
  or with --tab only until that tab's picture is drawn):
  `curl -s --unix-socket $XDG_RUNTIME_DIR/mission-app/inspect.sock -H 'content-type: application/json'
  -d '{"what":"<ask>","filter":"<f>","tab":"<id>"}' http://inspect/ask`

## Start here
1. Read this file.
2. Run `mission ledger mission/reverse-inspector --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
