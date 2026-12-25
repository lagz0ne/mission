# Handoff: embed

Repo: `dev/mission`. Mission page: `docs/missions/embed.md` (agreed by the human 2026-12-14).
Leads so far: 1 (2026-12-14); generation 2 starts on Mission's daemon (12-15); generation 3 (12-16) is the first on
Mission's daemon (the move of this lead, mig-embed).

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
- b-version (8198044): the command line on client 0.21.0.
- **Duke's yes, 2026-12-14 (ask-cmds): new commands `mission daemon` (start|stop|status) and `mission mcp`; the
  existing command names and output stay as they are.**
- **The human, 2026-12-14 (ask-live): "not now, not till we know those are on par".** A leg b-parity (after b-docs)
  proves Mission's daemon is on par with the live one; ask-live is asked again only after it.
- b-daemon (ce173c4): `mission daemon start | stop [--force] | status` (cmds/daemon.ts). Config words daemonHome,
  daemonServer (the npm prefix of @getpaseo/server), daemonNode; defaults under `$XDG_DATA_HOME/mission-daemon`.
  The home gets a mark file `.mission-daemon`; any unmarked home with files, and `~/.paseo`, is refused. Status exit:
  0 running, 3 not, 150 starting, 4 error. `mission daemon` is not in USAGE (its output stays the bash CLI's).
- b-mcp (7982ced): `mission mcp` (cmds/mcp.ts), a stdio MCP server, tools road, leg, open, log, close, note, claim, who.
  Each tool runs the bin once with the command's words. Writes need PASEO_AGENT_ID in the server's env (the
  command's scope then holds); b-rules must put it in the mcpServers env it gives a lead. A call runs in its own
  session: cancel, MISSION_MCP_CALL_MS (600s) or a signal to the server kills its checks too.
- **The human, 2026-12-14 (ask-mcp-tools): yes, tools rules, free and send too.** b-mcp-more (e8b016b).
- b-rules (ef7f4a3): when `<paseoHome>/.mission-daemon` exists, spawnLead chooses the lead's id and passes the rules
  as systemPrompt and `mission mcp` (env PASEO_AGENT_ID, PASEO_HOME, MISSION_CONFIG). The bin is named by MISSION_SELF,
  the config word `self` (the installed path: set it, a dist/ path goes stale), or itself. Gaps: adopt gets neither
  (output change needs the human); the bin path is stored in each lead's config for its life.
- b-skill (9770a83): mission-setup writes a `mission` pointer skill into `~/.agents/skills` and `~/.claude/skills`
  with a manifest `.mission-setup.json` (by, sha256 of SKILL.md); changes and takes out only its own; `--no-skill`.
- b-tinker (e822de5, 2606e8a): cmds/daemon.ts and cmds/mcp.ts are Tinker units (resources for side effects, operations,
  capsules daemonTool and mcpTool, a scope each in cmds/mission.ts); their tests run in tinker.json tests with the exits
  capsule. Root check: `offload --host vibea2 -- bunx tinker check` OK (a full check is pinned to vibea2, work/perf
  12-15: it reached 8.5-10 GB on the other host; plain test runs stay unpinned); after a change to an operation,
  `offload --host vibea2 --pull tinker.graph --pull tinker.effects -- bunx tinker check --write`.
- b-hosts done: Paseo's connected hosts work on Mission's daemon with no code of ours (scripts/hosts-smoke.ts, fbc9e99;
  PASS again on 47e5558). The app part is mission/app's: addHost only by ssh, a pairing link or a socket (ef1df3a); a
  host's page reads its workspaces and agents through hosts.client (47e5558), read only; host chats are its next leg.
- **The human, 2026-12-15 (ask-live): "let's only try if we are able to have all missions to show and continue
  working, and then we migrate them over gradually".** New legs: b-both, b-both-app, b-move, ask-move-name, ask-move.
- b-both (1c2ab7b): while Mission's daemon runs beside the live one, the command line, the plugin and bin/run.ts read
  both (server/both-port.ts) and route each write to the daemon that holds it; new things go home. The other counts
  only when its pid and (unix) socket are live and it connects; a stale pid is silent; a pid that does not answer
  prints one line in the CLI. A lead session goes only to a daemon with the .mission-daemon mark. Proof:
  `bun run build`, then `bun scripts/both-smoke.ts`; test/both-port.test.ts. Three Fable reviews.
- b-both-app (1644cf4, mission/app leg both-daemons): the app's server merges the same way; it reads the other's pid
  when mission-app starts: restart mission-app (its user service) after `mission daemon start`.
  No Gemini root (decided). Not run on this machine: that writes the home, the human's yes first.

## Done today (12-15)
- The human, 12-15 ~14:55: "Better check all with fable, make it dead safe" (answer to ask-daemon-unit, ask-install-verify
  and the move). Read as yes, each step gated on a Fable review with no findings left.
- b-unit (bdc721c): `mission daemon start` on Linux runs the daemon under `systemd-run --user --scope`, in the slice
  `<daemonUnit>.slice` (default mission-daemon), a new scope each start. It used to stay in the unit of the shell that
  started it (paseo.service, KillMode=control-group), so a restart of the live daemon ended Mission's daemon and all its
  leads. No IO class idle (Fable: on mq-deadline it can hold each read up to 10 s). daemon-smoke runs the real path.
  Done live 15:39: stop, start; status shows no warning; hosts, mission-app, mission/hosts' lead (closed, resumes on its
  next message) all fine.
- b-half (215aca3): start, new, adopt, retire and reporter refuse while the other daemon runs but times out (the command
  line's opener and the plugin's lead tools); a refused socket (stale paseo.pid) is not held.
- The bin installed again 15:39, built at 215aca3; backup mission.bak.20261215c; copied to mission.new, then `mv -f`
  (a running `mission mcp` keeps its inode).
- The 14:44 "IO burst" of Mission's daemon was accounting: Linux adds a reaped child's lifetime IO to its parent's
  /proc/<pid>/io; the idle collect had ended an 8.5 h lead process. work/perf now reads cgroup io.stat per unit.
- b-move (d8be879): moving a mission is park and start (the human, 12-15): the lead parks (handoff, streams logged),
  `mission retire`, then `mission start` with daemon: own; the next generation runs on Mission's daemon and reads the
  handoff. No Mission code: `bun run build`, then `bun scripts/restart-smoke.ts` (two scratch daemons, real haiku
  leads, the shell's Claude login carried; a worktree mission too). Ship a worktree before parking: retire keeps an
  unshipped one and start then takes its workspace back on the live daemon. Moving the live session (Paseo
  resumeAgent) was a dead end: a resumed agent lands in no workspace in Paseo 0.21.0.
- r-compact (9915f73): docs/research/compact.md. The human (ask-compact): yes, provider based; Codex shorter.
- b-tinker48 (54cda6a): the root on Tinker 0.48; G1 closed (lagz0ne/tinkered#134).
- draft-hosts (7d0def0): docs/missions/hosts.md, Mission across machines, a draft for the human.
- The move (the human 12-15 16:12, "Yes please, we'll get all over here": every lead, each after it answers ready and
  the preflight says GO; closed missions retire only; mission/* leads restart in worktrees). Done 15:47-18:22, each
  with retire's gates and the new id on Mission's daemon only (ledger notes on mig-w1, mig-w2, mig-busy):
  work/creative-prod, work/perf, tinkered/issues-zero, create/throughput, create/zero-issues, create/dub-flow,
  create/design-from-app, create/codex-backend (twice: the first start took its old worktree workspace on the live
  daemon), mission/app, mission/bugee. Retired only: mission/new-new, create/system, create/policy-service (its one
  commit ahead had landed as another sha). Heartbeats made again by the new leads: perf, issues-zero, zero-issues
  (seen in Mission's schedule list); throughput's crons and design-from-app's /loop are session-only (their word).
  Left on the live daemon: this lead (moves last) and four closed agents of no mission.

## Parked 12-16 (the human: "retire embeded to move on to make mission works cross and to migrate to smith")
- Shipped: everything (b-past a8a4c6c, this handoff). No open streams; claims freed.
- Handed over, not done here: ask-install (bin at origin/main with r-fix a6ac315 and b-past) goes to
  mission/migrate-to-smith, whose move waits on it, and mission/hosts (its real-host rerun waits on it); ask-scratch
  (the forced remove of the scratch worktree) and ask-pair are cut: the human moved on.
- b-compact still waits on the hub (hq-hil); whoever owns the daemons next restarts the plugin when it lands.

## Done 12-16 (generation 3)
- mig-embed: this lead runs on Mission's daemon (PASEO_HOME is its home; worktree m-embed under its worktrees folder).
- b-past: retire after the live daemon stops. A moved mission's ledger names leads that ran on the live daemon, and
  dirtyOf reads each author's agent record; with the live daemon off, retire ended with exit 1 and no output. Now
  `pastHome` (server/daemon-port.ts pastHomeOf; cmds/mission.ts) names the other home while it is stopped and its
  agents folder is there; src/mission/ctx.ts agentFiles reads it, and agentIndex never counts its records as live
  leads, nor does `mission who @paseo-<id>` (Fable 12-16, two rounds). test/past-home.test.ts. Not covered: bin/run.ts and the plugin (server/core is stamped; that
  path never read otherHome either); PASEO_HOST set (one daemon named).
- Next step 1 (start reusing an untagged worktree workspace on the live daemon) is cut: every lead has moved, so the
  case needs a mission still on the live daemon. If one comes, archive that workspace before its start.
- The checked live home (12-16 02:27): 999 agent records, no unarchived lead, no bad JSON.

## In flight
- The go (ask-move, 12-15 ~05:55 UTC) ran: the server 0.21.0 in Mission's daemon folder, the bin built at 03e57ff
  (backup mission.bak.20261215), `mission daemon start` (parity: ON PAR; plugins and relay loaded), mission-app
  restarted, `"daemon": "own"` first in the config (backup config.json.bak.20261215). Undo: restore the bin backup,
  drop the daemon word, `mission daemon stop`, restart mission-app.
- The trial: mission/hosts generation 2 runs on Mission's daemon; its mission tools work (open, verify, close, send);
  its hosts probe passed. Generation 1 landed on the live daemon by mistake: from inside a lead, PASEO_HOME won over
  the daemon word. Fixed in 65bfecb (cmds/mission.ts: with daemon: own, the home is Mission's daemon; 604 tests pass).
- b-hosts-carry (21afa53): Settings > Hosts was empty after the switch (the parity carry missed hosts.json). The
  three live hosts were added on Mission's daemon by hand (`paseo host add <connection> --label <l> --home <own home>`),
  all online; `mission daemon start` now carries hosts.json to a new home, checked by the pinned server's schema. A
  host added later on the live daemon does not follow: add it in Mission's app.
- b-compact: the hub owns the idle-compact plugin (hub request hq-hil: provider based, Claude 50 min / 200k, Codex
  26 min / 100k, others off). When it lands: restart the plugin on both daemons, see one compaction. Mission's own
  watcher was dropped (Mission's plugin is not loaded in either daemon).

- b-docs (5720011): README section "Mission's own daemon"; test/readme.test.ts ties it to the seam.
- **The human, 2026-12-14 (ask-parity): "carry over all, relay included".** b-parity (418a2d7): each `mission daemon
  start` carries the paseoHome word's config.json whole but OWN (cmds/daemon.ts) and, since 12-25, the accounts (mediator-2.md "Accounts in the daemon's config"), checked by the pinned server's
  loadConfig first, plus plugin-settings. `bun scripts/parity.ts`: ON PAR (config and providers). Not covered:
  plugins loaded, Paseo's tools in a live agent, the relay connected: a trial mission proves those.
- b-hosts-app part 1 (ef1df3a, mission/app): addHost only ssh, pairing link, unix/pipe. Part 2 (hosts.client) to come.

## Next steps
0. ask-install, then tell mission/hosts (its real-host rerun waits on it). ask-scratch: the scratch worktree.
1. (cut 12-16) Start reusing an untagged worktree workspace on the live daemon: every lead has moved.
1b. (done 12-15) The move of the live daemon's leads (the human's yes 12-15 on mission/hosts' ask-migrate; legs mig-*). Per lead,
   one at a time, stop at the first surprise. First the read-only preflight (GO/HOLD: running, background tasks, a
   workspace shared with another lead, uncommitted or unshipped work, the handoff where start reads it, heartbeats on the
   lead). Then: the lead ships its work and handoff; `mission retire` (exit 0, archive row for its id, "worktree removed"
   for a worktree mission, "retired <m>"); `mission start` (new id on Mission's daemon only, `Setup (...): ok`, gen+1).
   Heartbeats on a lead are completed when it is archived: carry each prompt and cron in the handoff, make it again
   from the new lead. Projects with worktrees (mission, create) start from a new worktree off origin/main or m-<slug>.
2. (done 12-16, b-past) Retire with the live daemon off reads its agents folder as pastHome.
3. Leads on Mission's daemon need it up: `mission daemon start` after a reboot (its scope does not survive one).
4. Tell mission/app: app/src/paseo/own.server.ts prefers PASEO_HOME for the daemon beside its own.
5. Setup (bin/mission-setup.ts) does not install the server yet: `npm install --prefix <daemonServer>
   @getpaseo/server@<client version>`.

## Changes to the bash CLI's output, with the human's yes
- 12-15 (ask-verify-escape, "Yes please"): `mission ledger --verify` runs every check as written, as open and close
  do. The bash CLI passed checks through jq @tsv and `read -r`, which doubled a backslash, so a check that passed at
  close failed at verify. The goldens stay as bash wrote them; test/golden-delta.ts maps them (asWritten, asRun).
  server/core (the old plugin core, stamped) still doubles; the compiled bin runs src/mission.

## Waiting on the human
- ask-install (12-16): install the bin built at origin/main (mission/hosts' r-fix a6ac315 and b-past), as before:
  build, backup mission.bak.20261216, copy to mission.new, `mv -f`, sha check; then tell mission/hosts.
- ask-scratch (12-16): `git worktree remove --force` of the hub tmp folder 2026-12-15-embed-unit/mission (detached at
  6570e57). Its uncommitted files are an older draft of b-unit/b-half; 215aca3 shipped the reviewed version. The
  auto-mode check denied the forced remove, so it waits on the human's yes.
- The bin was installed again 12-15 ~11:05 (f4e6063; backup mission.bak.20261215b) and 15:39 (215aca3; backup
  mission.bak.20261215c).
- The install of the bin with mission/hosts' r-fix (Next steps 0).
- ask-pair: the app paired with Mission's daemon; genui in mission/hosts' chat.

## How
- Every offload run of this repo (tests, tsc, tinker check) is pinned: `offload --host vibea2 -- …` (work/perf 12-16:
  a fallover to vibea copies a new worktree base, 22k files, and loads the disks the live apps share).
- Ship from the worktree: `git fetch`, `git rebase origin/main`, `git push origin HEAD:main`.
- The mcp smoke: `bun run build`, then `bun scripts/mcp-smoke.ts` (the MCP SDK client from the `paseo` install, or
  MCP_SDK_DIR; about 25s).
- The daemon smoke: `bun run build`, then `bun scripts/daemon-smoke.ts` (a real daemon in the cache folder, HOME a
  folder of the run; the server from the `paseo` install, or MISSION_DAEMON_SERVER). About 20s; a first start on a new
  home makes Paseo's database (92s once on this disk).
- The hosts smoke: `bun run build`, then `bun scripts/hosts-smoke.ts` (two daemons A and B in the cache folder; A
  adds B as a host, B's workspace read through A; about 30s).
- Facts about Paseo: its packages are under the global `@getpaseo/cli` install (`readlink -f "$(command -v paseo)"`);
  cite them as `<package> <path>`, never a home path.

## Traps
- server/core is the old plugin's core: scripts/stamp.ts marks it and a test fails on a change. Keep new fields out of
  it (daemon-port.ts reads the session through a cast).
- The fake Paseo (test/fake-paseo.ts) does what it is told: check a new client option on a real daemon (a probe on an
  owned daemon, no login, so no session starts).
- `bun build` reads node_modules, not bun.lock: after a lock change pulled from offload, run `bun install` here before
  a local build, or the build has the old packages.
- Other leads (mission/app, mission/bugee) now work in their own worktrees, but agents still use the main checkout:
  commit only your own paths; never `git add -A`.
- `mission start` reads this file from the ref: ship it before a new lead starts.
- `find /` for packages runs over a minute: go from the `paseo` bin.
- Paseo's skill sync writes to the home folders from `os.homedir()`, not PASEO_HOME: a second daemon at another
  version would fight the live one over its skills.

## Start here
1. Read this file and the mission page.
2. Run `mission ledger mission/embed --verify`. A FAIL or DO line is your first job.
3. Run `git log --oneline -10` and `git status --short`.
4. `mission road mission/embed`.
