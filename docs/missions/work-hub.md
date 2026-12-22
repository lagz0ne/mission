# Mission: work-hub

State: done 2026-12-22 (the Hub queue is retired)

Mode: solo (2026-12-22)
Doer: none

The Hub queue (`hubq`) took chores from leads to one worker on the Hub host.
It grew into a permission check: 41% of last week's requests waited on the
human at least once. On 2026-12-22 the human decided to retire it:

> "Remove those, retire and clean up the whole queue work, remove memories and
> instruction on all servers regarded to queue. Replace the current one with the
> approval, and nice thing that is can be done via current mail box"

The page before this decision is in git history (`git log -- docs/missions/work-hub.md`).

## What replaces the queue

- A lead does its host chores (deploy, env, restart) itself, with its repo's scripts.
- A thing that needs the human's yes is an ask leg on the lead's road.
  The Asks screen in the app shows what waits on the human.
- Work for another mission goes by `mission send` (the mailbox).
- The rail item Queue becomes Asks.

## Done when

- The app has no Queue screen. The rail and the dock show Asks. Tests pass.
- The lead rules say: work with no mission is an ask leg, not `hubq`.
- On the Hub host: the queue data is archived, `hubq send` refuses with a
  pointer, and the queue timer and watch are off. Open requests are cancelled
  with a note to their filers.
- Memories, skills and instruction files on both hosts no longer tell an agent
  to use `hubq`. Each removed file is in a backup archive first.
- Each lead that used `hubq` has been told, and create has its own deploy path.

## Must not

- Delete the queue data without an archive.
- Change another project's repo files: send the change to that project's lead.
- Stop `hub-idle-compact.timer` or other Hub timers that are not the queue.
