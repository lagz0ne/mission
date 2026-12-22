# Handoff: horrible-account

Written 2026-12-21 by the first lead (this session). Repo: `~/dev/mission` (worktree branch `m-horrible-account`).
Mission page: `docs/missions/horrible-account.md`. Leads so far: one. Do not resume it.

## Goal
Redesign Engines > Accounts so the human runs an account's whole life from the app: add, sign in, use, check room,
retire with hand-over. Compact and model pins once per harness. Good on desktop and phone. UX first, then UI.

## Done
- Mission page draft: `docs/missions/horrible-account.md`.
- UX doc: `docs/research/horrible-account/ux.md` (words, 8 jobs, rules, screens, flows, states, open picks).
- Live mockups: `docs/research/horrible-account/proto/index.html` (desktop + phone, scene buttons) and `proto.html`.
- v2 after the human's review ("not all the ux served"): account-first; ux.md section 1 maps each requirement.
- v3 after "how about mobile view": the phone has its own layout (Needs you on top, action sheets, settings
  sub-pages, one sticky main action, full-screen steps). ux.md 5.8. Scenes under "Phone only" in index.html.
- Concept drawing v2: https://tldraw.tini.works/r/572266d938f742189627dbc37a21a61f (the v1 drawing is out of date).

## In flight
- Mode: mediator since 2026-12-21. Doer: 389562b9-e6cc-46e3-8113-0cbeef8fa029 (Paseo agent, labels role=doer). Its brief
  is the five-part text in the lead's first prompt to it; resend from the page if a new doer starts.
In the ledger: `mission ledger mission/horrible-account --verify`.
- Done: build.model (6a0287ba), build.probe (e2a5d176), build.harness (merged 20520324).
- build.list: a worker builds the Accounts tab (list, detail, rolling sheet, probe now) in this worktree.
- Rule since 12-21 09:00 (the human: "this ran for an hour?"): codex P1s are fixed before a merge; P2s go to Follow-ups.
  Report to the human at least every 30 min.

## Next steps
1. build.list: review its screenshots and run its test; codex once; close.
2. build.add, then build.move, then build.retire, one worker at a time (all change the Accounts screen).
3. Live leg: install on the app, one real probe of a rolling token, the human uses it for one account task.

## Waiting on the human
- Nothing. The human said yes on 2026-12-21 ("okie, let's do"); probe every 30 min on; hand-over default Rolling picks.

## Follow-ups (codex P2s left by the round limit, 12-21)
- (fixed 2fd632c0) account-probe.server.ts:205 garbled daemon config.

- accounts-tab.tsx:161-163: a Needs you fix for a login hidden by the filter opens nothing; clear the filter.
- account-logins.ts:101-105: an older login read can land after a newer one; keep the newest read only.
- profiles.ts:68-72: a refresh reads accounts.book twice; one read per refresh.
- accounts-tab.tsx:748-752: two profiles of one login on one server look the same; show the profile label.

- account-add (3bb5d6fa): an unknown token answer with no fingerprint can be confirmed by any login on that profile.

## Traps
- On rebase onto origin/main: app/tinker.graph and app/tinker.effects clash (other missions regenerate them). Take
  main's, then run `bunx tinker check --write` in app/ and commit the result (mission/bugee note, 12-21).
- The live app on 172.18.0.1 drops the socket from a headless browser. For screenshots run
  `~/.local/share/mission-app/current/dist/server` with HOST=127.0.0.1 PORT=38999 APP_GATE=off PUBLIC_ORIGIN= .
- agent-browser cannot start here (no browser socket). Use Playwright from `~/dev/mission/app/node_modules`.
- Bug found, not fixed: `app/src/paseo/compact.server.ts:113` patches a profile's whole env on disk; the profile loses
  CLAUDE_CONFIG_DIR after a daemon restart. No profile has compact set today. The redesign sets compact on the base
  provider instead.
- The worktree has no node_modules; `bun run check:plain` needs `bun install` in `app/` first.
- Mockup fonts are not in the repo; the served copy in /tmp/opencode/ha/site has them.

## Start here
1. Read this file, the mission page and ux.md.
2. Run `mission ledger mission/horrible-account --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. Open the mockups: `preview /tmp/opencode/ha/site` (copy `proto/*.html` there first if /tmp was cleared).
