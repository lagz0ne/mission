# Mission: embed

Goal: Mission stands on its own. It is a Paseo client (the Mission app and the `mission` command line), not a
plugin on top of Paseo. It carries its own Paseo daemon inside, so it needs no Paseo installed beside it, and it
reaches other Paseo daemons daemon to daemon (its daemon adds them as hosts), never as a second client of theirs.

Asked by the human, 2026-12-14: "cleanup mission readme page. The current mission is nolonger a plugin onto of paseo,
but rather another paseo client. So we'll need to show as such. We'll want to also do the research to do embed paseo
in (so we can go independent from the external paseo), and connect to other paseo by paseo to paseo rather than the
otherway around. That'll help with the integrity of the work."
The human, 2026-12-14, later: "how might we instruct the session be opened by mission (via paseo) to have mission as
the skill to work on (similar to how paseo is introduced to those sessions)".
Agreed by the human, 2026-12-14: "Page: yes as written."

## What is there today (checked 2026-12-14)
- `README.md` and `OVERVIEW.md` still say "as a Paseo plugin": install with `paseo plugin install`, agent tools
  through `daemon.mcp.injectIntoAgents`, the Mission tab. Since then: the `mission` binary (`dist/mission`,
  docs/missions/bin.md: "no Paseo plugin is needed") and the app (`app/`, docs/missions/app.md: "Paseo runs
  underneath as the backend"). `server/`, `client/`, `paseo-plugin.json` remain; the plugin core is installed only
  as a test (docs/handoff/depth.md).
- The app's server has one link to an external Paseo daemon (`@getpaseo/client` 0.21.0, `daemonUrl` in
  `app/src/paseo/bridge.server.ts`). Paseo itself must be installed and running (`paseo --version`: 0.21.0).
- Other machines: the app lists and adds hosts on that daemon (`listHosts`, `app/src/paseo/hosts.ts`), as
  `paseo host add` does. So the hop to another daemon is already daemon to daemon; the daemon is not ours.

## Done when
1. README and OVERVIEW say what Mission is today: a Paseo client (app + command line + ledgers), how to set it up
   without a plugin, what runs where. Plugin-only text goes, or moves under one short "Legacy: the plugin" part.
   The human reads it and agrees.
2. Research, in `docs/research/embed.md`: how to run a Paseo daemon inside Mission. Is the daemon a package
   (`@getpaseo/*` on npm, the Paseo source), can it start in-process or as a child Mission owns, its home dir,
   config, providers, its version against `@getpaseo/client`, its license. Prior art named with trade-offs (an
   app that ships its engine: VS Code server, Docker Desktop, Ollama, Tailscale's tsnet). Options, and a pick.
3. Research, same file: daemon to daemon. How Paseo's hosts work (pairing link, host:port, ssh), what a remote host's
   agents, workspaces and timelines look like through the local daemon, what is missing, and the trust model (who
   holds which key). Pick, and why it keeps the work's integrity (one source of truth: Mission's own daemon).
4. Research, same file: Mission as the skill of the sessions it opens. How Paseo brings its skills (into the skills
   folders of Claude Code and of other agents) and its MCP tools into each session, and whether a daemon Mission owns
   can do the same for a mission skill. What Mission does today (the plugin's `agent.open.before` put the lead
   rules in the system prompt; `mission-hook session-start` brings them back after a compaction; `mission rules`
   prints them). Compare Claude Code plugins and skills, the AGENTS.md convention, Codex skills. Pick, with trade-offs.
   A constraint, the human, 2026-12-14: "to make it works with most of harnesses, we'll need to follow the way of paseo
   works". The mission skill reaches sessions the way Paseo's skills and MCP tools do, so it works in every harness
   Paseo drives (Claude Code, Codex, OpenCode ...). The research names the step that writes Paseo's skills, which
   harness reads which folder, how they are updated, and how MCP tools reach each provider; the plan follows that path
   and says where the lead rules go. Harness hooks (`mission-hook`, Claude Code only) are extras, not the base.
5. The human picks from 2, 3 and 4. Then a plan of legs on this road for the build; the build is its own leg set.

## Out
- Building the embed before the human's pick. A change of the command line output or the ledger format.
- Removing `server/`, `client/`, `paseo-plugin.json` without the human's yes.

## Rules
- Research from sources: Paseo's docs and code, packages on npm, mature tools. Every claim has its link or path.
- App files that mission/app claims: ask its lead first (`mission send mission/app`).
- One small commit per change; a cross-review (codex, or a fresh Fable agent: codex has no login here) before a leg
  is done.

## Must not
- Write a secret, a host name, a home path, a user name or an email in the repo. The repo is public.
- Change `~/.local/bin`, `~/.claude/settings.json` or the live Paseo daemon without the human's yes.
