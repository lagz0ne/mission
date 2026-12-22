# Handoff: work-hub

Rewritten 2026-12-22 by 7d97f26. Repo: `.`. Mission page: `docs/missions/work-hub.md`.

## Goal
Retire the Hub queue (`hubq`). Approvals go through the Asks screen and ask legs;
work between missions goes by `mission send`; a lead does its host chores itself.

## Duke's yes (rules text and the retire)
- 2026-12-22 ~16:35 UTC, on ask-queue: "Remove those, retire and clean up the whole queue work, remove memories and instruction on all servers regarded to queue. Replace the current one with the approval, and nice thing that is can be done via current mail box".
- This covers the lead rules text change: "Use hubq for work with no mission." became "Put work with no mission on your road as an ask leg." (`src/mission/texts.ts`, `server/core/texts.ts`, goldens).
- It ends the 12-20 yes for `HUBQ_FROM`: leads now get only `MISSION_KEY`.

## Done
- Repo: the Queue screen, its server, `server/term-read.ts`, `server/term-watch.ts`, the queue bench and the Hub fixtures are gone. The rail and the dock show Asks (`/asks`).
- The old queue work (queue-look, queue-swipe, route-resume, speed) is in git history before this retire.

## Open
- retire-tell: create/throughput, create/tool-max and work/perf were told (12-22 16:41). create needs its own deploy path; its CLAUDE.md and AGENTS.md still say "through the hub (hubq)": that is create's change.
- retire-hub (vibea, the Hub host): archive `~/work/queue` and the hubq KV bucket; `hubq send` refuses with a pointer; `systemctl --user disable --now hub-queue.timer hub-queue-watch.service`. Asked work/perf first, since `~/work` is its repo. Do not stop `hub-idle-compact.timer`.
- retire-memory: about 920 copies of `request-queue.md` and `hub-timer-off-use-disable-now.md` under `-home-rocky-work-tmp-*` memory dirs on vibea; a few lines in create, mastermind, mission and work memories; skill `hub-request`; on smith three memory files. Archive first, then remove.
- The road could not take new legs on 12-22: the mission tool said "an agent's shell cannot ..." (roles-build.3b). Sent to mission/mediator-2. Streams retire_app and retire_tell track the work until then.

## Traps
- `server/core/config.ts` keeps the skip label `role=hub-queue-worker` for compaction; harmless.
- An untracked `.cache-hubrun.ts` in the worktree root runs scripts on the Hub host. Never commit it; it fails the rules stage of the check.

## How
- `bunx tinker check --write` from the root, and from `app` after `bun scripts/embed-client.ts`. Only "tinker check: OK" with exit 0 counts.
- `mission who`, then `git fetch && git rebase origin/main`, check and ship with `git push origin HEAD:main`. Ask mission/app to release the app.
