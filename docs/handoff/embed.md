# Handoff: embed

Repo: `dev/mission`. Mission page: `docs/missions/embed.md` (agreed by the human 2026-12-14).
Leads so far: 1 (2026-12-14).

## Goal
Mission as its own Paseo client: README says so; research how to embed a Paseo daemon in Mission, reach other
Paseo daemons daemon to daemon, and bring the mission skill into the sessions Mission opens the way Paseo brings its
own; the human picks; then plan the build.

## Done
- Road written; the page has a third goal (the skill) and its constraint from the human (follow Paseo's way).
- `docs/research/embed.md`: Embed (pick: a child Mission owns, own PASEO_HOME, Unix socket, server pinned to the
  client's version), Daemon to daemon (pick: Paseo's connected hosts on Mission's daemon) and Skill (pick: the
  owned daemon's per-session way: lead rules in the system prompt, a `mission` MCP server, Paseo's skill sync off; a
  pointer skill in the home folders as an option). Each part cross-reviewed by a fresh agent; fixes are in.
- README.md and OVERVIEW.md rewritten (Mission as a Paseo client; plugin under "Legacy"); 33c9fc6, the human: commit as is.
- The human, 2026-12-14: "Pick: all three as written in docs/research/embed.md." Research Fable-reviewed (23a89fb).
- Build legs on the road: b-version, b-daemon, b-rules, b-mcp, b-switch, b-hosts, b-skill, b-docs; asks ask-cmds,
  ask-live. (The road lists them in reverse: `--after` does not move a leg that exists.)

## In flight

## Next steps
1. b-version done (8198044): the command line on client 0.21.0.
2. ask-cmds: new commands `mission daemon` and `mission mcp` need the human's yes, written here (CLAUDE.md).
3. b-daemon, then b-rules (spawnLead, src/mission/lead-cmds.ts:166, passes systemPrompt), b-mcp, b-switch (app part:
   ask mission/app, it claims app/src/paseo), b-hosts, b-skill, b-docs.

## Waiting on the human
- ask-cmds (pick: yes). ask-live, later (pick: new missions only on Mission's daemon).

## How
- Facts about Paseo: its packages are under the global `@getpaseo/cli` install (`readlink -f "$(command -v paseo)"`);
  cite them as `<package> <path>`, never a home path.

## Traps
- `bun build` reads node_modules, not bun.lock: after a lock change pulled from offload, run `bun install` here before
  a local build, or the build has the old packages.
- mission/app has a live lead with uncommitted files in `app/`. Commit only your own paths; never `git add -A`.
- `mission start` reads this file from the ref: ship it before a new lead starts.
- `find /` for packages runs over a minute: go from the `paseo` bin.
- Paseo's skill sync writes to the home folders from `os.homedir()`, not PASEO_HOME: a second daemon at another
  version would fight the live one over its skills.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/embed --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/embed`.
