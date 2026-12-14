# Handoff: embed

Repo: `dev/mission`. Mission page: `docs/missions/embed.md` (not yet agreed by the human).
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
- README.md and OVERVIEW.md rewritten (Mission as a Paseo client; plugin under "Legacy"); cross-reviewed; fixes in.

## In flight
- README/OVERVIEW: in the working tree, not committed, until the human reads them (leg `readme`).

## Next steps
1. The human: the page's yes, the README text, then the pick (embed, hosts, skill).
2. Plan the build as legs under `plan`: one Paseo version (CLI 0.17.6 vs app 0.21.0), the owned daemon, the hosts,
   the skill.

## Waiting on the human
- The page's yes; the README text; the pick.

## How
- Facts about Paseo: its packages are under the global `@getpaseo/cli` install (`readlink -f "$(command -v paseo)"`);
  cite them as `<package> <path>`, never a home path.

## Traps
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
