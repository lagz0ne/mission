# Mission: new-new

Goal: a new mission starts from its project in the missions menu, and it says two things up front: does it run
until done or keep going (a long run), and does it work in its own worktree (the default) or in the main checkout.

Asked by the human, 2026-12-15: "instead of the mission count onto the project, the sidebar menu of the mission, per
project should instead have a + button, and that one will trigger the new mission for the corresponding project ...
mission can be long run (just like bugee, or app, or throughput, or zero-issues) - and mission can be onto main or
onto worktree, by default wt."
Agreed by the human, 2026-12-15, with one more thing: "there should also be an indicator onto the sidebar, onto
menu detail and onto the header, don't make those go crazy, very subtle needed and that's it".

## What is there today (checked 2026-12-15)
- Each project head in the menu shows its mission count (`app/src/chats/menu-groups.tsx:189`). The only way in is
  one New mission button at the head of the menu (`app/src/chats/mission-chat.tsx:634`, key `c`). Its dialog
  (`NewMission`, `app/src/board/life.tsx:659`) asks project, slug and goal, and runs
  `mission new <project>/<slug> "<goal>"` (`app/src/board/new-mission.ts`).
- Worktree or main is per project, not per mission: the config's `worktrees` list. Today 2 of 5 projects have it.
  A mission of such a project gets `m-<slug>` from origin/main, and the ledger gets a step
  `worktree: <dir> on <branch>` (`worktree()`, `server/core/lead-cmds.ts:158`). Every other mission works in the
  project folder, and the readers skip the ledger line there (`server/core/ctx.ts:73`).
- Long run is not a thing in the tools. bugee, app, throughput and zero-issues are long only by their goal. Their road
  still ends in "◎ end  Done when", and the bar says "58 of 65 legs done" as if close to the end. zero-issues keeps
  going on a Paseo heartbeat its lead set up by hand.
- The command line has two homes: `server/core/` (the live plugin) and `src/mission/` (the Tinker port of
  mission/embed). Both have `cmdNew`.

## Prior art
- A "+" on each section head: Linear (new issue in that team), Slack (add to that section), GitHub (new issue in
  that repo). The place you click is the context; the global button stays for the case with no place yet.
- Worktree by default: Paseo's own new workspace (worktree or local), Claude Code `--worktree`, Conductor and
  Cursor background agents. Each agent works apart; main is the choice for a small fix or a tool that must see the
  live checkout.
- Long run versus until done: Linear projects (have an end) versus cycles and triage (go on); Kanban (a flow)
  versus a Scrum sprint (a box). A long run shows its current round and its pace, not a percent to an end.

## Done when
1. Menu: each project head shows a + in place of the count. It opens New mission with that project picked. The
   head's drag and Alt+Shift+↑/↓ still work; the + has its own label (`New mission in <project>`). The head
   button and key `c` stay for a new project or a project with no mission yet.
2. Dialog: two choices under the goal. Runs: Until done (default) or Long run. Where: Worktree (default) or Main
   checkout. Each sends its flag; the steps (`making`) are as today.
3. Command line: `mission new <project>/<slug> "<goal>" [--long] [--main]`. With no flag it does as today in a
   project with worktrees. Writes one ledger step line each (`kind: step`, the format kept): `checkout: main`,
   `run: long`.
   - Worktree is the default for every project with a git folder; the config's `worktrees` only gives its setup
     command (a project set to `false` stays on main). A mission keeps where it started: a ledger with
     `worktree:` or `checkout: main` wins over the config, and one with neither (all missions today) reads as now.
     So no running mission moves.
   - `--long`: the lead's first words ask for a page with "Each round" (where work comes from, what one round
     does, how it reports) in place of "Done when"; its road ends in "◎ rounds" not "◎ end", and its bar counts the
     current round's legs.
4. App: a quiet mark in three places, only where a mission differs from the default (until done, worktree): a
   long run gets a small ↻, a main mission a small branch mark, both muted, icon size, with a tip that says it.
   - Sidebar: on the mission's row, after its name (`app/src/board/mission-row.tsx`).
   - Menu detail: the brief's "Where it works" row says Worktree or Main, and a Runs row says Until done or Long
     run (`app/src/chats/brief-more.tsx`).
   - Header: beside the mission's name (`app/src/chats/mission-chat.tsx:756`).
   - A long run's progress line shows the current round, not legs of all time. No colour, no badge, no motion.
5. Tests: the command line (golden test of each flag and of an old ledger, both homes), the dialog and the +
   (browser tests), `tinker check: OK`, style, all through offload. A cross-review of each diff. Shipped and live.

## Out
- A wake-up for a long run (a Paseo heartbeat). Its lead can set one as zero-issues did; the tools do it later, in
  its own leg, after the human names it.
- Moving a running mission between main and a worktree (`mission worktree` does main to worktree already).
- Marking today's long missions (bugee, app, throughput, zero-issues) long: each lead can add the line itself once
  it ships; I tell them.

## Rules
- Files another live mission claims (`mission who`): agree with its lead first. Today mission/bugee claims
  `app/src/board/life.tsx`, `app/src/board/new-mission.ts`, `app/src/chats/mission-chat.tsx` (and has a leg on the
  New mission dialog's timeout); mission/non-mission-chat changes `mission-chat.tsx`; mission/embed claims
  `src/mission/lead-cmds.ts`.
- The new flags, the new ledger lines and the road's "◎ rounds" change the command line: this page is where Duke
  says yes to them.
- One small commit per change.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
- Change `~/.local/bin`, `~/.claude/settings.json` or the config file on this machine without the human's yes.
