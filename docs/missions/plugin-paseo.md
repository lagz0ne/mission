# Mission: plugin-paseo

Lead: `mission status mission/plugin-paseo`.
Mode: mediator (2026-12-21).
Doer: d2673e9c-0aca-436a-88c2-cf3f49130e59 (2026-12-21).
Accepted: 2026-12-17, the human: "yes" (to this page as shown inline, row 9's push included).

The human, 2026-12-17: "mission -> paseo via paseo connections, and paseo -> mission via mission plugin". Then: "the
mission to be a centralized place for controlling mission, and the work need to be reliable and consistent". Then:
"we don't make up things that paseo can't do, we'd rather integrate more tightly. The goal is the missions can be
running on multiple paseos. And if down for whatever reason, likely we can bring the mission to be continued on the
other paseo without too much to lose (because the mission ledger are stored centralized)".

## Mission to Mission
On 2026-12-17 the human chose Mission's integrated Paseo on both ends of a cross-host run.
Mission controls how the lead starts and what context it receives on each machine.
The existing Paseo connection carries the traffic between the two installations.

Home owns the mission's state. The receiving Mission runs the lead in its local checkout
with its own authorized account. If that machine goes down, the human selects another
Mission installation. The next lead continues from the central ledger, road, notes,
handoff and last pushed revision. At most the unpushed work is lost.

On 2026-12-17 the human combined this work with mission/isolated. This mission owns
lead isolation on every Paseo harness, including custom ones. The same project revision
and mission input should give the lead the same instructions, skills, tools and guards
across hosts. Personal context stays out on start, resume, harness switch and handoff.
The [isolation acceptance criteria](isolated.md) remain part of this mission.

## Words
- **Home**: the one Mission (its daemon and service) that keeps every ledger, road, claim, handoff file and the config.
- **Host** means a Mission installation running its integrated Paseo via `mission daemon`.
  This includes home. SSH and relay are ways to connect the integrated daemons.
  A running plugin on a standalone Paseo does not establish that Mission manages the launch.
- **Move**: start the next lead of a mission on another host, from the central state.

## What a lead needs on home and on a Mission host over SSH or relay
| # | Need | Paseo's own way (no made-up parts) |
|---|---|---|
| 1 | start, park, retire and move a lead | `hosts.client(serverId)`: create agent, worktree, archive |
| 2 | the mission tools | plugin `agent.open.before` → `tools`; the call goes home on the plugin's subscription |
| 3 | the `mission` command in its shell | plugin `agent.open.before` and `terminal.create.before` → `env` PATH |
| 4 | its checks run where its code is; the result in the central ledger | plugin `execCommand` |
| 5 | its rules and the mission-lead skill | plugin `agent.open.before` → `appendSystemPrompt` |
| 6 | the MCP servers granted to it | plugin `agent.open.before` → `mcpServers` |
| 7 | its account moves when out (rotation) | b-shared owns account rotation. Use host usage or a turn limit and `switchAgentProvider` |
| 8 | its chat, file links, Changes and road in Mission's app | host link; Mission's app routes |
| 9 | its branch is on origin after each turn, so another host can go on | plugin `agent.turn.after` → `git push` of the mission branch |
| 10 | Mission sees a host down, and the human sees it on the board | `hosts.list()` / `observe()` status |

## Success
- Meet all five [isolation checks](isolated.md#success). Report missing harness or
  source coverage as untested. The live isolation switch needs separate human approval.
- The operations test (`bun scripts/ops-matrix.ts`) runs rows 1-10 for a lead on home and on a second Mission installation,
  and prints one row each: pass, or fail with the cause. All rows pass.
- Move test: the test stops daemon B while its lead works. The board shows B down within 2 min.
  `mission start <p/s> --host C` makes a lead on C. It has the same branch from origin, the same ledger, road and
  notes, and the handoff file. Its first `mission ledger --verify` matches the one on B. It lost only unpushed work.
- Same: rows 2, 3 and 4 give byte for byte the output they give on home.
- For the managed path, check both ends before starting or moving a lead. A missing
  Mission launch configuration or incompatible capabilities must give a concrete reason.
  No silent fallback to an unmanaged launch. Existing leads keep working through the transition.
- Use one home for the ledger and grants. The receiving installation owns local execution.
  Accounts (the human's design, 12-22, through mission/app): for each account the user picks share
  (Mission copies the login to the hosts the user picks) or connect on its own (each host signs in itself).
  Nothing is copied unless the user shares that account. Never copy personal settings.
  A move carries a shared account's grant and leaves an own-sign-in account to the destination.
- Work tools (the human, 12-22, through mission/app): before a start or a move, the preflight checks the
  mission's work tools on the target host (for example its project's gh account). It names each missing
  tool, so the app can offer carry over (shared account) or mint a new one. No lead starts without its tools.
- Planned migrate test (human's yes, 2026-12-22): the human moves a running mission from B to C while both are up.
  C passes its checks before the move. The lead on C keeps the same mission key, ledger, claims and queued messages.
  Only one lead writes at the cutover. A late call from B is refused. If C's checks fail, B and its lead stay as they were.
  The board shows a planned migrate apart from recovery after a host loss.
- Seen by the human: one real mission moved from one real host to another, in Mission's app.

## Not in
- Supporting arbitrary standalone Paseo installations as new Mission hosts or adding
  another network protocol. Preserve the existing connections between integrated daemons.
- Anything Paseo cannot do. A gap that needs Paseo to change goes to the human as an ask, not into code here.
- A move without the human's word. Mission shows the host down and offers the move; the human starts it.
- New mission commands or a new output, except `--host` on start (it exists). Back with the human's yes.

## Must not
- Copy credentials or change personal settings for isolation. Keep existing leads on
  their current launch path until an approved switch and restart.
- Change the ledger format, a command name or a command's output.
- Touch `~/.local/bin`, `~/.claude/settings.json`, a live lead, a live ledger or a real host without the human's yes.
- Put a secret, a host name, a home path or a user name in the repo.
- Break the leads that run on hosts now (broker path). Both paths work until leg ask-switch.
- Change mission/account-auto-rotation's code while its lead is live.

## Verify
- Run `bun test`, then `bun scripts/ops-matrix.ts` and its move test using three scratch
  Mission installations (home, B, C), each with `daemon: "own"` and the plugin from this
  worktree. An installed Paseo CLI probe is diagnostic only.
- Exercise a plugin-only standalone endpoint as a negative case. Also test two managed
  hosts with the same unexpected instruction or missing guard. Agreement between hosts
  alone must not pass. Compare each against the project and Mission requirements.
- Mission's app: agent-browser opens row 8 for a lead on B, and the board with B down. A screenshot of each.
- Leg proof: one real mission moved between two real hosts, after the human's yes.

## What fails today (leg gaps runs the test first and fills this in)
- Run of 2026-12-17 (`bun scripts/ops-matrix.ts --allow-fail`, e3b811d): rows 1 and 10 pass (C offline in about 2 s on
  a clean stop; a network cut is not measured). Rows 2-6 and 9 fail first because the plugin does not install:
  Paseo's plugin build refuses a module outside `client/`, `server/`, `shared/` (five `server/` files import
  `../src/mission`). Leg b-pack fixes that; the run after it shows the real gaps of rows 2-6 and 9.
- Row 5 on an ACP provider: Paseo gives ACP no `appendSystemPrompt`. Such a lead reads its rules with `mission_rules`.
- Plugins run only with `pluginsEnabled: true` in a daemon's config: b-ready shows "not ready: plugins off".
- Row 8: a genui file link fails in Mission's app on any host: "blinks, then not found" (the human, 2026-12-17).
  genui's File chip needs Paseo web's `/h/<server>/workspace/<id>` address (genui `client/web.ts:202`); Mission's
  app uses `/workspaces/<space>/file?path=&host=` (`app/src/routes.tsx:207`). A relative path never opens
  (genui `client/web.ts:201`).
- Rows 2-6 on a host go through the broker, a Paseo tunnel and lead tokens today. Rows 7 and 9 for a host lead, the
  move, and a host down: unknown; the test measures them.

## What Paseo gives a plugin (checked in 0.21.3, `@getpaseo/plugin` dist/server)
`agent.open.before` sets tools, appendSystemPrompt, env, mcpServers; `terminal.create.before` sets env;
`agent.turn.after` runs after each turn; a subscription can push to home; `execCommand` runs a process. No hook
loads a skill file. The ssh host runs 0.21.0: leg research checks each of these there.
