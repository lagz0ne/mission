# far-hold: the goal loop for leads on far hosts (design, far-hold.1)

A far lead runs on another host's Paseo and reaches home only through the far shim
(`~/.local/share/mission/bin/mission`, server/lead-shim.ts). The far host has no ledger, no checkout and no lead hooks.
Built in far-hold.2 (12-21). Nothing is installed on a host: that waits on the human.

## 1. How smith gets its facts now
| What | Read from | file:line |
|---|---|---|
| Is this a lead | Paseo agent record, labels role=lead | server/core/hooks.ts:123-129, 153 |
| The road (states, --waits) | the ledger JSONL on local disk | server/core/hooks.ts:27-44 (read at 30) |
| The end word (WAITING: jobs/workers ends the turn) | last line of the turn text | server/core/hooks.ts:17-20, 79 (commit 336d8bec) |
| Does a worker run | every agent record in the live Paseo homes | server/core/hooks.ts:49-59, 81; homes and live from bin/mission-hook.ts:32-38 |
| Hold log | ~/.cache/lead-budget/loop-hold.log at home | server/core/hooks.ts:82-86 |
| Road nudge | plugin agent.turn.after, or the Stop hook when no plugin | server/plugin.ts:297-305; hooks.ts:98-121, 156 |
| Rules, at session open | plugin agent.open.before, appendSystemPrompt | server/plugin.ts:286; server/lead-hooks.ts:19-25 |
| Road + ledger + rules after a compaction | SessionStart hook, matcher "compact", runs mission ledger/road/rules | bin/setup-lib.ts:52; hooks.ts:175-192; bin/mission-hook.ts:41-43 |
| Install of hooks | mission-setup writes Stop, SessionStart, PreToolUse into settings.json | bin/setup-lib.ts:49-54; bin/mission-setup.ts:34-39 |

A far lead today: rules yes (`session.systemPrompt` at start, src/mission/lead-cmds.ts:528; a compaction keeps them).
Hold no, road nudge no (the home plugin sees only its own daemon's turns), road + ledger after a compaction no.

## 2. How a far lead gets the same facts
One far program does both hooks: `mission-hook`, a new launcher file beside the shim. It runs `mission.cjs` in hook mode.
The command words stay the ones home has: `mission-hook stop`, `mission-hook session-start`. No new command name.

**stop**, in this order (each step can end it; any error prints nothing and exits 0, so the turn ends):
1. No `PASEO_AGENT_ID`, or `agent_id` (a helper): exit. `stop_hook_active`: exit too, but a road it shows whole is told
   to home first (`"again": true`), as home keeps the last road each chat showed (12-25). A
   road that home prints for the lead keeps what it said too, under its header's time, so home knows which road that was.
   A print of an earlier turn that is old now does not count as a road; one printed in the same turn does, also when a leg
   changed after it. Home keeps the end of each turn that calls it and the print
   it showed, and so knows which turn a print is of.
2. No token file `~/.local/state/mission/leads/<PASEO_AGENT_ID>.json`: not a lead, exit (as isLeadAgent, hooks.ts:133-137).
3. End word is human or none: read this host's doers and workers (section 3). None and one runs: exit, no call.
4. Call home once: JSON-RPC `mission/hold` with facts only, never the turn text:
   `{"end": "human"|"jobs"|"workers"|null, "road": <a header line of this mission's road>, "board": <"· board ·" in text>, "worker": <bool>}`.
   Since 12-25 also `shown` (the time in the header of a road that is there whole), `alone` (the text is the end line and
   nothing else) and `session`. A shim from before that sends none of them: its quiet turn is asked for the road, as then.
   Home takes the mission from the token, not from the call. It answers `{"reason": "<text>"}` or `{"reason": null}`.
   A jobs/workers end still calls home: the road nudge can speak then (built so, 12-21; the first draft skipped it).
5. A reason: print `{"decision":"block","reason":"<text>"}`. Same bytes as smith gives.

Home side: lead-mcp.ts `answer()` (server/lead-mcp.ts:499) gets the method before the tools/call path. It runs in the
controller process (no `mission` process spawn), as a read (`reading`, :489), so it never waits behind a write.
It calls a split of loopHold/roadNudge that takes the facts above (hooks.ts), with home's own homes for workers.
holdOnly = the token has a plugin (linked host: its plugin may send the nudge). Home writes loop-hold.log, one log as now.
A sender token, or a reporter: `{"reason": null}`.

Home unreachable: one try, cap `MISSION_SHIM_HOOK_MS` (default 3000 ms), not READ_MS x 2 tries (20 s). Refused port: ms.
Hung tunnel: 3 s. 401, 5xx, or an old home with no `mission/hold`: print nothing, keep the token file. The turn ends, as today.

**session-start** (matcher compact): three existing shim reads, `ledger`, `road`, `rules`, in parallel, 10 s cap each.
The text is the same as sessionStartHook (hooks.ts:184-190). Ledger fails: print nothing. No home change.

## 3. "Does a worker of this mission run" for a far lead
The far lead starts workers with create_agent in its workspace (worker.md): they run on the far daemon, which is live
(the hook runs in its session). The hook reads `$PASEO_HOME/agents/*/*.json` (default `~/.paseo`) with the test of
hooks.ts:53-55 (role=worker, the token file's mission, not archived, running or initializing). Home checks its own homes
in `mission/hold` too. A worker on a third host is not seen; WAITING: workers covers it.
A doer that home starts for a far lead (doer-far) runs on that host with labels role=doer, project and mission, so the
hook counts it the same way (server/lead-shim.ts workerHere reads role doer or worker).

## 4. What changes ON a far host (tell the human first)
Files, by a Paseo terminal there (as installSenderVia). Token files are never touched. In `~/.local/share/mission/bin/`:
`mission.cjs` rewritten with hook mode; `mission` launcher rewritten (same text); `mission-hook` new, 0755, like
LAUNCHER (lead-shim.ts:83-96) but exit 0 when no node or bun.
- `~/.claude/settings.json`: a copy first (`settings.json.bak-<time>`, as setup-lib.ts:282), then two entries merged in.
  Every other key and hook stays. With Claude profiles that set `CLAUDE_CONFIG_DIR`, each such `settings.json` too.

The entries, filled in (no PreToolUse guard on far hosts in this leg):
```json
"Stop": [{ "hooks": [{ "type": "command", "command": "\"$HOME/.local/share/mission/bin/mission-hook\" stop", "timeout": 15 }] }],
"SessionStart": [{ "matcher": "compact", "hooks": [{ "type": "command", "command": "\"$HOME/.local/share/mission/bin/mission-hook\" session-start", "timeout": 60 }] }]
```

## 5. Refresh the shim without a mission
Pick: a new flag on an existing command, `mission-setup --host <name> [--dry-run] [--remove] [--no-hooks]`.
- It opens a terminal there with senderTerm (server/host-sender.ts:84). It needs a workspace home made there once.
- It writes the three bin files with a new `refreshScript()`: installScript (lead-shim.ts:25-40) minus the token line.
  Home keeps only token hashes (server/lead-tokens.ts:96), so it cannot write a token file again anyway.
- It merges the settings on the host with a small node script (settings text stays on the host). --dry-run prints which
  files and events change, and writes nothing.
- mission start/new --host and mission sender also write `mission-hook` (a file only; nothing runs it without settings).
No new command name; a new flag (the lead decides if it needs Duke's yes). Not picked: home pushes a new mission.cjs on
an old version call; it hides a write.

## 6. Repo changes
- server/core/hooks.ts: split loopHold/roadNudge into a facts form; stopHook keeps its output (golden-hooks.json).
- server/lead-mcp.ts: `mission/hold` in answer(); read class; token's mission; sender and reporter get null.
- server/lead-shim.ts: hook mode in SHIM; HOOK_LAUNCHER; installScript also writes mission-hook; refreshScript();
  SETTINGS_MERGE script text. **Keep VERSION and SHIM_VERSION "1"** (lead-mcp.ts:55, :578): a bump makes home refuse
  every live far lead until it is started again.
- bin/mission-setup.ts, bin/setup-lib.ts: `--host <name>`; far wantedHooks with the shim path.
- docs/research/hosts-shim.md, README: the far hooks and the refresh line.
Tests:
- test/lead-shim.test.ts: stop with not a lead, stop_hook_active, agent_id, WAITING: jobs, a local worker: 0 calls to the
  fake home. Ready leg: block line equals stopHook's. Home refused, hung (cap 300 ms), 401, 500, old home: no output,
  exit 0, token kept, under cap + 200 ms. Hook launcher, no node: exit 0. session-start text equals sessionStartHook's.
- test/lead-mcp.test.ts: `mission/hold` uses the token's mission; sender, reporter: null; plugin token: hold only; one log line.
- test/loop-hold.test.ts: the facts form gives the same text as before for each existing case.
- test/install.test.ts: refreshScript writes no token; the merge keeps other hooks, is idempotent, makes a copy, refuses
  a non-object and a mission-hook that is not the shim's. A guard: SHIM VERSION equals SHIM_VERSION.

## 7. Cost per turn end (rough, not benched; numbers on a shared box are rough)
| Path | Rough ms |
|---|---|
| Any Claude agent on that host, not a lead (workers too) | 40-60 (sh + one node start; no fetch probe) |
| Lead, WAITING: jobs/workers, or stop_hook_active | 40-60 |
| Lead, local worker runs | 50-90 (+ agent dir scan, 5-30) |
| Lead, call home, in-process hold | 100-250 (tunnel round trip + ledger read + home homes scan) |
| Home refused / hung | +~0 / +3000, then the turn ends |
| session-start (compactions only) | 300-1000 |
Measure with the bench script (benchctl) before any speed claim.

## 8. Risks
- settings.json of a far host is a live file of the human's. Install only after the human's yes, per host.
- Claude profiles with their own `CLAUDE_CONFIG_DIR`: a hook in `~/.claude` alone misses those leads.
- A far host that also runs mission-setup from a checkout: both are "mission-hook" (setup-lib.ts:90). The merge must refuse, not replace.
- Every Claude agent on that host pays ~50 ms per turn end. Step 2 must stay first and cheap.
- Linked hosts (plugin, missionLink=home) use the plugin's socket shim, not this one. Not covered here.
- Seen, outside this leg: sessionStartHook reads only cfg.paseoHome (hooks.ts:177); stopHook reads both (:153).

## Open questions for the lead
1. Does `mission/hold` (a JSON-RPC method, no CLI word) need Duke's yes? My read: no. 2. Does the `mission-setup --host`
flag? 3. Touch each `CLAUDE_CONFIG_DIR` settings file the far Paseo config names, or only `~/.claude/settings.json`?
