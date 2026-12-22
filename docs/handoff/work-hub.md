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
- Live: app build 2026.12.22-1806 (main a8a37a15) shows Asks in the rail, no Queue (checked 19:02).
- Hub cut 19:00 UTC on the Hub host. Archive: `~/work/archive/hubq-retire-20261222` (requests.json, 508 requests; queue-dir; units.txt; memory-before.tgz; skill-hub-request; vibee and easel file backups). Undo: `systemctl --user enable --now ~/work/config/systemd/hub-queue.timer` (and `hub-queue-watch.service`), `ln -sfn ~/work/bin/hubq ~/.local/bin/hubq`.
- `~/.local/bin/hubq` there is a wrapper: send, attach, note and cancel refuse with a pointer; reads go on.
- Memories: smith edited (backup `~/.local/share/hubq-retire/smith-memory-20261222.tgz`); Hub host: work memory, create, mastermind and mission memory lines, skill hub-request archived. create's leads wrote their own memory hub-queue-closed.
- vibee CLAUDE.md and easel AGENTS.md: shipped (vibee 5a372ab, easel 427ae13 through its ship.sh).
- `~/work` docs, units-off and memory: done by the hub's own agent (e66a165). Never raw `systemctl disable` a hub unit: use `work config off <unit> "<why>"`.
- Left: create's CLAUDE.md, AGENTS.md and docs (create/throughput ships them after my answers of 19:06); mission/app makes /queue go to /asks.
- The road could not take new legs on 12-22 ("an agent's shell cannot ...", roles-build.3b); sent to mission/mediator-2. Streams retire_* track the work.

## Traps
- `server/core/config.ts` keeps the skip label `role=hub-queue-worker` for compaction; harmless.
- An untracked `.cache-hubrun.ts` in the worktree root runs scripts on the Hub host. Never commit it; it fails the rules stage of the check.

## How
- `bunx tinker check --write` from the root, and from `app` after `bun scripts/embed-client.ts`. Only "tinker check: OK" with exit 0 counts.
- `mission who`, then `git fetch && git rebase origin/main`, check and ship with `git push origin HEAD:main`. Ask mission/app to release the app.
