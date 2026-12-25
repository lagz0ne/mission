# doer-far: a doer for a lead on another host (design, doer-far.1)

> Since 12-25 (crew-far) a mission on another host has up to five doers: see crew.md. Below, "one doer" and "a second waits on a
> later leg" say how it was before.

Since fed0da8b (f-place), a new lead with no pin can start on another host. `mission doer start|stop|set|answer` refuse
such a mission (src/mission/doer-cmds.ts:434, server/core/doer-cmds.ts:116 `farSays`). So a far mission gets no doer.
mission/app waits on this for the Doer part of New mission on far servers. Round 1 was a design only. Built on the branch (doer-far S1-S5), not on main until the human says yes to the new lines
(ask leg ask-doer-far-lines).

**Status (12-23):** S1 4217ba63, the local probe: PASS. Paseo keeps a `paseo.parent-agent-id` label that home sets, so S6
is not needed. S2 8acf2c92 (start, stop, set), S3 f7c67588 (answer), S4 ac1e705b (rules line, doer CTX), S5 (these docs).
The vibea probe as written in section 5 step 2 is not run: it ran as the human and started a mission, and both are the
human's. It moves after go-live to leg doer-far-proof: a real far lead calls `mission_doer start` with its own token.

Words: **far lead** = a lead that runs on another host's Paseo, with a token at home (server/lead-tokens.ts).
**far workspace** = the workspace that `hostStart` made for it there, tagged `mission.host` = the host's serverId and
`mission.onHost` = the mission key (src/mission/lead-cmds.ts:424-427, 470-495).

## 1. Reach

**Pick: run the command at home, as now, and let the home's many port send each Paseo call to the far host.**
No new path. Both callers already run the home command with a port that holds the far host:

| Step | file:line |
|---|---|
| The far lead calls `mission_doer` with its token. lead-mcp runs the home command with MISSION_FAR_MISSION, MISSION_FAR_HOST, PASEO_AGENT_ID. | server/lead-mcp.ts:590; cmds/mcp.ts:157-160 |
| The home command reads that as the caller `remote` = {mission, host (serverId), name}. | server/lead-mcp.ts:515-521; cmds/mission.ts:231 |
| The human runs the same command (shell, or the app, which runs the CLI as the human). | app/src/board/lifecycle.server.ts:247-270 |
| The command's Paseo port = home + beside + each host with a lead's token now. | cmds/mission.ts:210; server/mission-port.ts:26-37; server/host-start.ts:305-326 |
| `run` goes to the daemon that holds its workspace; cancel, set, answer, archive, metadata go to the daemon that holds the agent. | server/many-port.ts:84-93 |
| The far daemon gets the call through the home's host link (a routed client), with the same port code as home. | server/daemon-port.ts:299-317 (`hostPort` -> `portOn`) |
| hosts-probe already showed: a workspace, an agent, a turn, metadata, archive on host B through A's link. | scripts/hosts-probe.ts:1-6 |

So the change is small. In src only:
- Drop the refusal at src/mission/doer-cmds.ts:434 for a far mission.
- Find the far workspace, not the home one. Use the lookup `hostStart` uses: `metadata["mission.onHost"] === key` and
  `metadata["mission.host"] === serverId` (src/mission/lead-cmds.ts:470). Never make one: only `mission start --host` makes it.
  It must also be the far lead's own workspace (`workspaceId` of the lead as its host lists it), so an older tagged one is
  not picked.
- Read the far agents and workspaces from that host's own port (`host(serverId)`, server/many-port.ts), not the merged
  list: a home doer is not the far lead's, and a host that does not answer is refused with line 1, never read as "no doer".
  Start takes the mission's start lock (`lock`, src/mission/lead-cmds.ts), so two starts cannot make two doers.
- The serverId and the far lead's id come from `caller.remote` (the far lead), else `host.farLeadOf(key)` (the human at home;
  src/mission/types.ts:61, 124).

Not picked:
- **Run `mission doer` on the far host through a terminal** (termOpener, server/host-start.ts:38-58). It needs the ledger,
  the config and the doer cap there. The far host has none of them (far-hold.md). More moving parts, no gain.
- **Paseo's serverId on create_agent / send** (the far lead's own Paseo tools). That is what `farSays` tells the lead to do now.
  It skips the doer cap, the birth tag, the "decided:" line and the mode cap. It is the gap, not a fix.

The plugin path (server/core) stays as it is. Its port is home + beside only (server/plugin.ts:92-97 `bothDaemons`), with no
host link. No caller that may run a far doer comes that way: a home agent is not the far lead (refused by the level check),
and a linked lead has no `doer` command (server/mission-link.ts:7 `linkedCommands`). So `farSays` stays in server/core
(server/core/doer-cmds.ts:46-48, 116), and the two cores say different things for a far mission. The doer-cmd test then
tests the far case on the mission command alone, and keeps the core's refusal as a test of its own.

## 2. Who may call

The same level rules as at home. The level check runs before the far branch (src/mission/doer-cmds.ts:431-432).

| Caller | Level | Result | file:line |
|---|---|---|---|
| The far lead, by its own token (`remote` = this mission) | 2, lead | yes. Its call has no mission tool, and it needs none: the shell rule skips `remote`. | src/mission/who.ts:98, 270 |
| The human at home (a terminal, or the app as the human) | 3 | yes | src/mission/who.ts:99 |
| A far doer, by its lead's token and x-mission-doer | 1, doer | no: `doer` needs level 2. lead-mcp also refuses a doer's call to a tool outside DOER_TOOLS. | src/mission/who.ts:97; server/lead-mcp.ts:587 |
| A lead of another mission (`remote` = other) | 0 | no: read only | src/mission/who.ts:98 |
| An agent at home, when the lead is on another host (a lead's record of this mission left here, too) | 0 | no: read only. Only the far lead or the human. | src/mission/doer-cmds.ts (cmdDoer) |
| A home agent of the mission (not its lead) | below 2 | no | src/mission/who.ts:270 |

No new rule. The far lead's agent id goes in the birth tag (`by`), as at home.

## 3. Labels, worktree and the Doer: line

**Labels**, set by `P.run` on the far daemon:
```json
{ "project": "mission", "mission": "app", "role": "doer", "paseo.parent-agent-id": "<the far lead's agent id>" }
```
The first three are as at home. The fourth is new, and only for a far doer. The far shim knows a doer only as the
running child of its lead: labels role=doer, project, mission, and `paseo.parent-agent-id` whose token file is of that
mission (server/lead-shim.ts:391-399 `childOf`; test/far-doer.test.ts:1-4). Paseo sets that label only when an agent makes a
child with its own tool. A doer that home makes has no parent, so home must set it. **Open:** does Paseo keep a
`paseo.*` label that a client gives? The probe (section 5) answers it. If no, the fallback is a shim change: `childOf`
also takes the birth tag `metadata.mission.by` = the lead's id. That needs a shim install on each host (human's yes).

**Birth tag**, as at home (src/mission/doer-cmds.ts:282-283):
`{ "mission": { "key": "mission/app", "project": "mission", "slug": "app", "role": "doer", "by": "<caller id>", "workspace": "<far ws id>" } }`.
`by` is the far lead's id, or "" for the human.

**Model:** with no `--model`, use the provider and model the far lead runs on (`PortAgent.provider`, `model`). Home's
`cfg.doer` names an account of home, which the far host may not have (hostStart picks the host's own account for the
lead: src/mission/lead-cmds.ts:536). Mode and effort: as at home, inside the doer cap.

**Worktree:** the first doer works in the far workspace, the lead's worktree there. This is the same as at home, where the
first doer shares the mission's worktree.
**A second doer on a far host: refused in this leg.** `secondTree` runs git at home on home paths
(src/mission/doer-cmds.ts:185-262; `m.dir`, `git worktree`, `merge-base`). For a far mission those paths are on the host.
A later leg can do it through the host's terminal (`checkOn`, src/mission/types.ts:120-122).

**Doer: line:** start says the same line as at home: `Put on the page: Doer: <id> (<date>)`. The far lead writes it in the
page in its far worktree. Home does not need it to know a far doer: the token, x-mission-doer and `childOf` do that
(src/mission/who.ts:97).

**The doer cap.** `start` counts the far doers (its host's own port lists them: `liveDoers` over `host(serverId).agents("all")`), so at
most 1 is started on a far mission in this leg. The write-time cap (`scope`, server/core/ctx.ts:213-219) reads only home's
records. It does not see a far doer, so a far doer's write is not capped there. With one far doer at most, this is safe.
It matters only when the second far doer comes (a later leg).

**stop, set, answer:** `liveDoers` and `pickDoer` find the far doer in its host's own port (`host(serverId)`). Then
cancel, archive, updateAgent, setAgent and answerAgent go by that port to its daemon, and so do the birth tag and the
retired tag (`meta` takes the port): not by the merged list, which sends a call for an agent it does not list (one just
made, or archived) home. A read there that fails is line 1; a change that fails says Paseo's error, as at home. The ledger
lines (the open streams of its legs, "decided:") are written at home, as now. A far doer writes as `paseo-<its id7>`
(test/far-doer.test.ts:189), so `stop` finds its streams as at home. `treeEnd` finds no "doer worktree:" line (no second
doer), so it does nothing.

**Answering file prompts**

For Claude auto and explicit auto-review doers, the lead reviews tool prompts on the host that owns the doer. The lead explicitly allows or denies each request with a reason, including outside paths, unresolved edits and symlinks whose destinations home cannot verify. The daemon still resolves the request. A plan, mode change or question keeps its own rules. Resolve profiles on the owning daemon. For Codex auto (Default Permissions), ambiguous profiles and other or unknown modes, Mission still reserves file approvals for the human because home cannot resolve remote links.

## 4. What the hook sees

- **The far lead's Stop hook** (`mission-hook stop`, far-hold): `workerHere` reads `$PASEO_HOME/agents/*/*.json` on the far
  host. It counts a record with role=doer or worker, this project and mission, not archived, running or initializing
  (server/lead-shim.ts:569-585). A doer that home starts there has that record on that host, with those labels. So the hook
  sees it, and a running far doer ends the hold, as at home (server/lead-shim.ts:600-603).
- **Home's `mission/hold`** (`holdAtHome`, server/lead-mcp.ts:326-339) reads only home's homes, so it does not see a far
  doer. It does not need to: the far hook sends `worker: true`, and `holdOn` takes it (server/core/hooks.ts:108-110).
- **The far doer's own Stop hook**: its call carries x-mission-doer. Home gives a doer's turn no hold
  (server/lead-mcp.ts:578-579).
- Note: the far hook is built, but it is not installed on any host yet. That waits on the human (far-hold.md section 4).
  Until then, no Stop hook runs there, so a far lead has no hold.
- **status / board DOER column:** `doerOf` reads the many port's list, so it shows the far doer while its host is in the
  port. Its CTX part reads home's records (`contextTokens`): 0 for a far doer. That shows as `0k`, not `-`. It is a small gap. Slice S4 fixes it.

## 5. Tests

Unit and golden tests (no host):
- test/tinker/doer-cmd.test.ts: lines 140-145 now expect the refusal for `{ remote: true }` and `{ far: true }`. Change them
  to the mission command alone (not `both`): a fake port with a far workspace (`mission.host`, `mission.onHost`) and the
  far lead. Check: start runs in the far workspace with the 4 labels and the far lead's provider; `--second` is refused;
  no far workspace is refused; set, stop and answer find the far doer and their calls carry its id; the lead can approve a path in Claude auto or explicit auto-review; the human (`far: true`, tty) may start it. The plugin's core still says `farSays` (its own test).
- test/many-port.test.ts: `run` in a host's workspace goes to that host; `cancelAgent`, `setAgent`, `answerAgent` by a
  host agent's id go to that host. (The change routes are there; add the three doer calls if they are not covered.)
- test/far-doer.test.ts: a doer with the 4 labels and no Paseo parent is a child of its lead (`childOf`): it writes as
  itself. An archived one, or one whose parent label names another mission's lead, goes as nobody (already there: :88).
- test/far-hold.test.ts: `workerHere` counts a running far doer with these labels, and not an archived one.
- texts golden: the rules line for a far lead changes (section 6, line 4): both texts files, and the golden that holds it.

A live probe, in two steps:
1. **Local first, no host:** `scripts/far-doer-probe.ts`, built like scripts/hosts-probe.ts (two Paseo daemons A and B
   in a cache folder, the mock provider). From A, through A's link to B: make a workspace with the two host keys, `run` a
   doer there with the 4 labels, read the labels back (does `paseo.parent-agent-id` stay?), tag it, `setAgent`,
   `cancelAgent`, `archiveAgent`. It prints one line for each call, then PASS or FAIL: n. It writes nothing outside its folder.
2. **On vibea, after the human's yes** (I do not run anything on vibea): the same calls against a real far mission whose lead
   runs on vibea. Run `mission doer start <key> "say hi, then stop"` as the far lead, then `set --effort low`, then
   `stop`. Read the record on vibea (a terminal there): labels, birth tag, archived. Check that `mission road` and the
   far lead's ledger show the "decided:" lines. Cost: one short doer turn on vibea's account.

## 6. Slices

Each slice is one commit. Sizes are rough (lines changed, code + tests).

| # | Slice | Files | Size |
|---|---|---|---|
| S1 | Probe, local: scripts/far-doer-probe.ts (two daemons, mock provider). It answers the label question before any build. | scripts/far-doer-probe.ts | ~130 |
| S2 | doer start/stop/set on a far mission, in the mission command: drop the refusal, find the far workspace, the 4 labels, the far lead's provider, `--second` refused, no far workspace refused. Tests in doer-cmd (mission command) and many-port. | src/mission/doer-cmds.ts, test/tinker/doer-cmd.test.ts, test/many-port.test.ts | ~70 + ~120 |
| S3 | doer answer on a far mission: the lead decides verified review tool prompts. Tests. | src/mission/doer-cmds.ts, test/tinker/doer-cmd.test.ts | ~20 + ~40 |
| S4 | The rules text for a far lead (line 4 below), both texts files, its golden. Doer CTX for a far doer: `-`, not `0k` (pair.ts `doerK`, both). | src/mission/texts.ts, server/core/texts.ts, src/mission/pair.ts, server/core/pair.ts, goldens | ~15 + ~20 |
| S5 | Docs: roles.md and doer.md get a far doer part. far-hold.md notes the far doer. | docs | ~30 |
| S6 | Only if S1 says Paseo drops `paseo.parent-agent-id`: `childOf` also takes `metadata.mission.by`. Shim install per host (the human's yes). | server/lead-shim.ts, test/far-doer.test.ts | ~10 + ~30 |
| later | A second far doer (worktree through the host's terminal) and the file check through `checkOn`: a leg of their own. | | |

Not changed: the bash CLI command names (`doer` is not a bash command; no name changes). The JSONL ledger format.

### New or changed output lines (each needs the human's yes), filled in

1. Start on a far mission whose host does not list its workspace (offline, or no lead started there):
   `mission: host vibea does not list a workspace of mission/app: it is offline, or its lead was not started there (mission start mission/app --host vibea)`
2. A second doer on a far mission:
   `mission: a second doer of mission/app on host vibea waits on a later leg: go on with one doer`
3. An allow of a path ask from a far doer in Codex Default Permissions or another mode without delegated review:
   `mission: doer 1a2b3c4 asks for src/a.ts on host vibea, where mission cannot read its links (Write): that is the human's. Add an ask leg: mission leg mission/app ask-doer ask "doer prompt Write: <why>"`
4. The rules line for a far lead (src/mission/texts.ts:69, server/core/texts.ts:40). Now:
   `Your lead on another host: mission_doer refuses. Use Paseo there, label it {project: mission, mission: app, role: doer}, and note each decision: mission note mission/app <leg> "decided: <what>".`
   New:
   `Your lead on another host: mission_doer starts your doer on this host, as at home. One doer: no second one here yet.`
5. Removed from the mission command (it stays in the plugin's core): `mission: the lead of mission/app runs on another host: mission doer runs a doer at home only for now. Start the doer there with Paseo, and name it on the page's Doer: line.`

The other lines of start, stop, set and answer stay word for word. The model in the first line of start is the far lead's.

## Open questions for the lead
1. Does Paseo keep a client's `paseo.parent-agent-id` label? S1 answers it. If no, S6 goes in, and it needs a shim install per host.
2. Model: the far lead's provider when `--model` is not given (my pick), or `cfg.doer` as at home?
3. An allow of a path ask from a far doer goes to the human (my pick). Or allow it with only a text check of the path (a link there could point out)?
4. Who runs the vibea probe (step 2), and when? I do not run anything on vibea.
