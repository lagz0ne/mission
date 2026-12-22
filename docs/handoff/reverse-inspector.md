# Mission: reverse-inspector

Lead: 4669db5 (generation 1). Accepted: not yet. The human's words (12-22): "send reverse command to client, ask
client to answer ... we don't even need to wait for metrics to get moved on".
Mode: solo (2026-12-22).

## Mission
A lead asks a live Mission tab what is on its screen now, over the socket the tab holds, and reads the answer in seconds.

## Done when
- `screen` ask: a live tab answers with the elements in its view: role, name, text, box, plus focus, open dialogs, scroll.
- `look` ask with a CSS selector: a live tab answers with each match's box, key styles, and what covers its centre.
- `errors` ask: a live tab answers with its last 50 errors (window error, unhandled rejection, console.error/warn) since load.
- `cd app && bun run check:plain` says `tinker check: OK`, with a test that reaches each new ask's exits.

## Not in
- A picture of the screen (pixels). Back when the human asks for one.
- Acts on the tab (click, type, go to a page, reload). Back when the human asks for one.
- The Paseo plugin panel (client/panel.tsx). Back when a bug there needs it.

## Must not
- The tab runs no code the server sends (no eval). Asks stay a fixed list. Only the human lifts it.
- The ask stays on this machine: the 0600 unix socket only, nothing on the public origin.
- The start budget stays: the new collectors load with tab.ts, 2 s after the start. The error catch is the one
  exception: a tiny hook at start, so early errors are kept.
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
Add three read-only asks (screen, look, errors) to the app's existing reverse inspection, ship them live.

## Done
- Found 12-22: reverse inspection is live since 12-13 (e32628c, app/src/inspect). Asks today: where, storage, worker,
  scope, react, memory. A curl `where` on the live socket answered from the human's tab at 05:03 UTC.

## In flight
In the ledger: `mission ledger mission/reverse-inspector --verify`. Nothing builds before the human's yes (leg ask-yes).

## Next steps
1. Get the human's yes on this page (leg ask-yes).
2. Build screen, look, errors in app/src/inspect/tab.ts; the error hook in cmds/browser.tsx. Tests in app/tests.
3. Ship to main; tell mission/app (it owns the live release) and get the release out.
4. Run the live curl checks; close the streams.

## Waiting on the human
- ask-yes: build as this page says? Pick: yes, text only, no pixels, no acts.

## Traps
- `bun scripts/inspect.ts` needs `bun install` at the repo root and in app/ (one-core.ts reads root node_modules).
  curl on the socket needs nothing.
- A tab on an old build answers `unknown` for a new ask. Reload the tab after the release.

## How
- Ask: `curl -s --unix-socket $XDG_RUNTIME_DIR/mission-app/inspect.sock -H 'content-type: application/json'
  -d '{"what":"<ask>","filter":"<f>","tab":"<id>"}' http://inspect/ask`

## Start here
1. Read this file.
2. Run `mission ledger mission/reverse-inspector --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
