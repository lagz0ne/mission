# Mission: hosts

Goal: Mission works across machines. A lead can run on another machine that has a Paseo daemon, and it still reads and
writes its ledger, road and claims, talks to the other leads with `mission send`, and shows in Mission's app, with
one source of truth: Mission's own daemon and its ledgers on the home machine.

Asked by the human, 2026-12-15: "are we able to orchestrate across hosts?", then: "let's draft the cross host as
well, soon we'll see the need". Draft by mission/embed; not agreed yet.

State: done 2026-12-15 (build, shim and r-fix on main, each proven on the real host; see docs/handoff/hosts.md).

## What is there today (checked 2026-12-15)
- Paseo: connected hosts. Mission's daemon adds another machine's daemon by ssh, a pairing link or a socket, and
  `hosts.client(serverId)` gives that daemon's whole API through the link (`@getpaseo/client dist/hosts/index.d.ts`).
  One hop only (`connected-hosts/session.js:43`, `link.js:89` in `@getpaseo/server`). Research and trust model:
  `docs/research/embed.md`, "daemon to daemon". Paseo's docs: "use the CLI to launch and manage agents on another
  reachable Paseo host" (https://paseo.sh/docs/orchestration.md).
- Proven here: `scripts/hosts-smoke.ts` (daemon A adds B, reads B's workspace through A). Starting or messaging an
  agent on B through A has not run.
- Mission's app: a host's page lists its workspaces and agents through Mission's daemon (47e5558), read only; host
  chats are mission/app's next leg.
- Mission: the ledgers, the claims, the handoff files and the repo checkouts are on the home machine. The mission
  tools reach a lead as an MCP server that runs `mission mcp` beside the lead (`cmds/mcp.ts`, the session in
  `src/mission/lead-cmds.ts`), so a lead on another machine has no ledger to read. `mission send` and the other
  commands reach the daemons of this machine only (`server/both-port.ts`: two local daemons, 1c2ab7b).

## Done when
1. Research, in `docs/research/hosts.md`, each with sources and a pick:
   - The port to a remote host: `bothPort` (1c2ab7b) grown to N ports, each remote one through Mission's daemon's
     host link. Which calls work through `hosts.client` (run, send, archive, terminals, timelines), and which do not.
   - The ledger and claims for a remote lead. Options: the mission MCP server stays on the home machine and the remote
     lead reaches it (an HTTP MCP server through the link, or Paseo's own way, if it has one); or the files are synced
     to the remote machine. Name prior art (remote dev: VS Code Remote, Codespaces; job runners: Buildkite and GitHub
     agents, which keep state on the server). Pick with trade-offs. The lead's pick for now: one copy on the home
     machine, reached through MCP, so there are no sync conflicts.
   - The repo on the remote machine: who checks it out, how a worktree is made there, how commits come back (push to
     the remote, as today).
   - Logins: the remote daemon's provider logins are its own; what Mission needs there, and what it must never copy.
   - Trust: what a remote lead may do on the home machine (its own ledger and claims only), and how that is enforced.
2. The human picks from 1. Then a plan of build legs on this road.
3. The build, with a proof that runs: a lead on machine B opens and closes a stream in its ledger, claims a file, and
   gets a `mission send` from a lead on machine A; the road and Mission's app show it.

## Out
- Moving a running mission from one machine to another (a later step; the move in mission/embed is for one machine).
- A change of the command line output or the ledger format.
- Hosts more than one hop away.

## Rules
- Research from sources: Paseo's docs and code, packages on npm, mature tools. Every claim has its link or path.
- App files that mission/app claims: ask its lead first (`mission send mission/app`).
- One small commit per change; a cross-review (codex, or a fresh Fable agent) before a leg is done.
- Start after mission/embed's migration (ask-move), so the two do not mix.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
- Change `~/.local/bin`, `~/.claude/settings.json`, the live Paseo daemon or another machine without the human's yes.
