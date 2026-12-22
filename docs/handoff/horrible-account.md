# Handoff: horrible-account

Written 2026-12-21 by the first lead (this session). Repo: `~/dev/mission` (worktree branch `m-horrible-account`).
Mission page: `docs/missions/horrible-account.md`. Leads so far: one. Do not resume it.

## Goal
Redesign Engines > Accounts so the human runs an account's whole life from the app: add, sign in, use, check room,
retire with hand-over. Compact and model pins once per harness. Good on desktop and phone. UX first, then UI.

## Done
- UX v3 and mockups: `docs/research/horrible-account/ux.md`, `proto/index.html`. Accepted 12-21 ("okie, let's do").
- Build (7 slices): model, list, harness, probe, add, move, retire, verify; all on main.
- Live on smith: 19d3c68a (12-22 05:43), c515f51 with Mission's master/detail layout (5bbdf6f7, the human's ask
  12-22 05:47), cfbcc737 (read loop, Needs you per server), 31c5a6b3 (usage: closed agents, profile fallback by key),
  439b7328 (2 s list timeout, server named) asked of mission/app 11:20.

## In flight
- Mode: mediator. Doer: 389562b9-e6cc-46e3-8113-0cbeef8fa029. On Paseo 0.22.3 send_agent_prompt has no notifyOnFinish:
  run subscribe_agent on the doer for finish notices.
- Deploys go through mission/app (mission/migrate-to-smith has no lead). Proof: curl 172.18.0.1:38491/api/health and
  the mission-build meta.
- Take first: live.deploy4 (mission/app's reply), then live.try (the human's real account task).

## Next steps
1. Check deploy of 439b7328 (health 200, new build stamp); close live.deploy4.
2. live.try: the human opens Accounts and does one real task; fix what they report.
3. end: run the Done when checks on the mission page.

## Waiting on the human
- live.try: one real account task on the live app (pick: Probe now on a Claude long-term token).
- Codex CLI is signed out in ~/.codex; the human runs `codex login` (the doer used codex-mission's home).

## Waiting on others
- mission/app leg usage-022: Paseo 0.22.3 gives no Claude usage report (codex, copilot only); 0.21.1 does. Until it is
  fixed, Claude logins show "Paseo gives no Claude usage on this server" and leave Needs you.

## Follow-ups
- None open from codex; all P2s of the ship review fixed in live.p2, live.usage, live.hang.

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
