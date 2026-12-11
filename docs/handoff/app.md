# Handoff: app

Written 2026-12-11 by paseo-863273b. Repo: this repo. Mission page: `docs/missions/app.md`.
Leads so far: paseo-863273b (generation 1). Do not resume it.

## Goal
Mission is the app people use; Paseo is only its backend. Swiss, compact, fast, kind to a phone's battery.
Stack: shadcn + @tinkered/core + @tinkered/react, in `app/`.

## Done
- Brand and theme (4f0b498, 68e3ca2), app shell and frame (9e31733, b8b321e).
- Plugin host (2ff928b): Paseo plugins run unchanged; approval per plugin on the device; Rail, palette,
  plugin screens and settings.
- Agent chat (641a4f2): /agents and /agents/<id>; genui's transformers and renderers in the timeline;
  slash commands; composer pills. Stream events drawn once a frame; a hidden tab follows nothing.
- One start chunk (ef2c7d9): start code 196.6 KB gzip by `tinker check`, one request.
- Plugin panels and workspace slash commands (dd445be, 7641275).
- Board live (e9452fc): the Missions list from the real ledgers as they change (folder watch +
  remoteData), each lead from Paseo labels.
- Mission sheet (aa93608): `/?m=<project>/<slug>`, every leg with goal, notes, streams; lead composer.
- Asks: /asks lists every ask leg; an answer goes on the leg as a `human:` note (the line
  `mission note` writes, by human), then to the lead when one runs.

## In flight
In the ledger: `mission ledger mission/app --verify`.

## Next steps
1. paseo-backend (Duke, 12-11: the daemon socket moves to Mission's Bun server), in slices:
   - 1 agents (0439aa9): server link `src/paseo/bridge.server.ts`, live keyed `agents` + `agent.send`.
   - 2 chat (8562970): timeline page and follow over the bridge (`feed.ts` stops using `daemon`).
   - 3 plugins: `src/paseo/relay.ts` is a stand-in DaemonClient (a Proxy): each call goes to
     `daemon.call`, each observe* to the `daemon.observe` stream; the server allows only the methods it lists
     (`bridge.server.ts`). Paseo's own `createPaseoApi` runs on it, so plugins keep the whole API. The page
     build swaps `daemon-client.js` for `src/paseo/no-daemon-client.ts` (vite.config.ts): the API is 6 KB
     gzip, the client 720 KB. Dev keeps the real file (unused).
   - 3 commit 6dd758f. 4: the `/paseo/ws` vite proxy is gone; the built server runs genui with the stub
     (sockets: /rpc only).
2. The battery and speed bench (Done when 9 and 10): render counts and a phone-class CPU profile,
   beside Paseo's app.
3. host (Done when 11): the built server as a service on its own subdomain (asked of the hub; the name is
   in the hub request), behind a password the server makes at first start.

## Waiting on the human
Nothing. Duke, 12-11: the current mark stays; no codex cross-reviews for this mission.

## Traps
- tinker/plain flags a helper called by name unless it closes over state: make steps members of
  one object the factory returns (see `src/paseo/feed.ts`), or inline them.
- A Tinker keyed resource's build must not write a cell: the chat's first read waits for a frame.
- Rolldown splits start code per lazy-chunk set unless the `$initial` group in `vite.config.ts` stays.
- gh in this repo: `git gh <args>` (a repo-local alias), not plain `gh`.
- A new rpc call on a running dev server faults `missing`: restart the dev server after adding one.
- Start bundle is at the 200 KB budget (199.9 KB): new screens load lazily; a wire type with no
  page-side check is `z.custom<T>()`, not a zod schema.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/app --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. In `app/`: `bun run check:plain` must print `tinker check: OK`; run heavy checks on the job runner.
