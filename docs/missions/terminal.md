# Mission: terminal

Goal: a terminal is a first-level thing in the Mission app, like missions and chats: its own item on the Rail and
its own list. Every terminal has an owner, a project or a mission, so that the owner's cleanup ends it and none is left
unmanaged. A mission knows its terminals and can use them, mostly to get the human's sudo password or yes, without the
lead ever seeing the password.

Asked by the human, 2026-12-16: "add terminal as a first-level primitive rather than just a secondary being burried
... sidebar also have terminals; mission aware of those terminals and can access to those (and mostly use to get user
sudo password or permission). work via paseo."
The human, 2026-12-16, on the first draft: "it is quite pointless to tie those to a project. However, it is important
to clean those to not leaving unmanaged, so, those'll be added meta to make sure the project or mission on cleanup can
also control those properly".
Agreed by the human, 2026-12-16 03:20: "Yes to the page. Lead types into my terminal only after I hand it over."

## What is there today (checked 2026-12-16)
- Paseo's daemon runs the terminals (listTerminals, createTerminal, observeTerminals, captureTerminal, killTerminal,
  renameTerminal; `app/src/paseo/bridge.server.ts:114-193`). The app draws them with xterm.js
  (`app/src/paseo/terminals.ts`, `terminal-screen.tsx`, 1af0da5).
- They are buried: you reach them only from a workspace row (`app/src/paseo/spaces-screen.tsx:118`,
  route `/workspaces/$space/terminals`). The Rail (`app/src/shell/rail.tsx`) has Mission, Chats, the missions
  and Settings, no terminals.
- `mission term -- <cmd>` (`src/mission/term.ts`): a lead opens a new terminal in its workspace that runs the
  command; the lead's metadata `terminal` says it waits there; the app sends a push and shows it at the lead's asks
  (`app/src/paseo/permits.tsx:217`); the lead gets the output and the exit code, never the keys. The terminal is
  killed when the command ends.
- Leads also have Paseo's MCP terminal tools (create, send keys, capture, list) with no tie to a mission.
- Paseo keeps no metadata on a terminal: its list gives id, name, cwd, workspaceId, title, activity, createdAt
  (`TerminalInfoSchema`, @getpaseo/protocol 0.21.0 `messages.js:6880`). `createTerminal` takes an `agentId`,
  but the list does not give it back. So the owner has to be kept by Mission.

## Prior art
- VS Code, JetBrains: a terminal panel is a top-level view, a list of named sessions; a task opens its own terminal and
  marks it.
- tmux / Zellij: sessions and windows by name; any client can attach, read the screen, send keys.
- Kubernetes ownerReferences and its garbage collector: each object names its owner; when the owner goes, its objects
  go. Docker labels with `docker container prune --filter label=...`: clean up by a tag.
- tmux user options (`@key` on a session): a small tag the tools read back.
- sudo / polkit agents, ssh-askpass: a program that needs a secret asks a trusted prompt the human types in; the
  program gets only the result. `mission term` already works this way.

State: done 2026-12-16 (generation 3). Items 1, 2, 3, 5, 6 proven by a run (ledger dw.1-dw.6); 4 and 7 rest on notes
(4: gen 1 browser check, live since a955033; 7: one test/worktree.test.ts timeout that fails on origin/main too).

## Done when
1. An owner for each terminal: Mission keeps a record, terminal id -> owner (a mission `<project>/<slug>` or a
   project), who made it and when. `mission term` and the app write it when they open one. A terminal with no record
   is unmanaged. Tests cover each case.
2. Cleanup by owner: `mission retire` ends the mission's terminals; a sweep (`mission terms --sweep`, and on the
   daemon's timer) ends the terminals whose owner is gone (a retired or archived mission, a removed project) and
   names the unmanaged ones. It never ends an unmanaged one by itself.
3. A Terminals item on the Rail, beside Chats. It opens one flat list of every live terminal, not grouped by
   project: its name, its owner as a tag (or "unmanaged"), its age, and a mark when a lead waits on the human there.
   A tap opens it whole. From the list the human sets or changes the owner, or ends a terminal. A new one asks for its
   owner. A phone switches to it at the head of the menu. Live as terminals come and go.
4. A mission knows its terminals: the mission's chat shows the terminals it owns; the board shows a lead that waits
   in a terminal as waiting on the human.
5. A lead can list and read the terminals its mission owns (`mission terms`, and the same as a tool on the
   mission MCP server), and ask the human through `mission term` as today, also as an MCP tool. A lead types into a
   terminal the human opened only if the human allows it (see ask-access).
6. A password never reaches the lead, the ledger or a log: a test proves `mission term` gives back the screen only.
7. Checks pass (`tinker check: OK`, style, the browser tests through offload), a cross-review of each diff, shipped
   and live in the app.

## Out
- A change of the `mission` command line output or the ledger format (new commands only).
- Terminals on other hosts than the daemon's.
- A change of the live tools in `~/.local/bin` or the live Paseo daemon.

## Rules
- Files another live mission claims (`mission who`): agree with its lead first. Today mission/app claims files in
  `app/src/chats`; the Rail, routes and terminal files are free.
- One small commit per change; a cross-review before a leg is done.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
- Let a lead send keys to a terminal the human did not hand over.
