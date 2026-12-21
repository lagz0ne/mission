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
In the ledger: `mission ledger mission/horrible-account --verify`. Take `ask-design` first: nothing is built before
the human's yes.

## Next steps
1. Read the human's answer on ask-design. Write "Accepted: <date>, <their words>" on the mission page.
2. Fold their changes into ux.md and the mockups. Re-shoot at 1440x900 and 390x844.
3. Plan build slices under leg `build` (suggested: read model per server/account; Accounts list+detail; add flow;
   probe; hand-over; Harnesses tab with compact on the base provider and shownModels pins).

## Waiting on the human
- Yes to the mission page and design (leg ask-design).
- Probe every 30 min for token accounts in rolling: pick on.
- Hand-over default: pick "Rolling picks".

## Traps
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
