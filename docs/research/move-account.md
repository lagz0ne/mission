# Contract: move one agent to another account (`mission move`)

Against main c41ceb78. No code yet, and none before the human's yes for the new words. **Gap** marks what today's code
cannot give, with the smallest way. First version: one lead or doer, same tool, same machine; model, effort and
permission stay.

## 1. The words and the answers

```
mission move <key> --part lead|doer|doer-2..5 --to <profile> --check-id <64 hex> [--json]
mission move <key> --status <request> [--json]
```

Each answer and each refusal is this object with exit 0; without `--json` it is the `message` alone.

```json
{"version":1,"requestId":"move-3f9a0c2b7d1e4a58","revision":2,"mission":"journal/print","part":"doer-2","from":"home","to":"studio",
 "state":"pending","reason":{"code":"turn","message":"Waiting for this turn to end."},
 "canRetry":false,"canUndo":false,"since":"2026-12-27T22:00:00.000Z","stale":false}
```

The request id is made from the check id: a second tap gives the status of the first. `revision` and `since` change with state or
reason. `stale`: an open request that no controller looked at for 3 minutes. `canRetry`: after a new review.

| state | final | codes |
|---|---|---|
| pending: nothing was sent | no | `queued`, `turn`, `permission`, `messages`, `other_move`, `host`, `guard` (a keeper's rule) |
| moving: the one switch may be out | no | `switch`, `tools` (on the new account, proof not complete) |
| moved | yes | `done` |
| refused: it is on its old account | yes | before a request is saved (`requestId` null): the codes of `--check`, `check` (not what was reviewed), `other` (one is open). After: the codes of `--check`, `declined`, `not_taken`, `waited`, `ended` |
| unknown: being checked, never sent again | no | `reply_lost`, `no_reply`, `no_tools`, `other_account`, `gone`; `no_request` for an id with no file |

Wrong words: exit 2 and a usage line of their own. An agent, a sender or a far caller: exit 2, "Only a person can move an
account." (The app calls as a person today.) The agents' tools and a linked host's command do not get the word.

**What stays**: `--check` with its words, JSON and codes; with none of the three words still "Moving is not available yet, only
the check.", exit 2 (move-check.ts:74); the usage line (:78) to the letter, as the app reads it.

- **Gap, the check id** (:93, :222) holds room and probe times, so each refresh makes another and most confirmations
  would fail. Way: hash only what the person agreed to (mission, part, accounts and logins, server, agent, generation,
  workspace, model, effort, permission) and the agent's last request id, so an old review does not work twice.
- **Gap, doers** (:83): `--check` refuses each doer. Way: the binding that doer recovery reads (doer-heal.ts:37, not exported).
- **Gap, a busy lead** (:147): `--check` says no while a turn runs, so `turn` shows only when one starts after the review.

## 2. The saved request

`<ledger folder>/.account-move-<16 hex>.json`, mode 0600: ids, the facts agreed to, state, reason, times, the switch's message id.
No secret, no mail address, no chat text. The ledger does not change. The command makes the file once (exclusive, fsync)
under the mission's lock. After that only the controller writes it, under the same lock; a retire, migrate or start may
end a *pending* one. Final files go after 30 days.

A keeper of its own in the controller (made beside lead-mcp.ts:437) looks every 10 s while one is open. **Gap**: the rotation's look
cannot do it, it returns at once with no `rotation` in the config (rotation.ts:184, 407).

After a restart of the controller: **pending** starts from the look again. **moving** was written before the call, so it never
calls again: it looks for the agent on the new account, then for the message id in Paseo's queue and timeline, else
unknown. **unknown** only looks. Final states: nothing.

## 3. Who holds back

Open means pending, moving, or unknown with the agent not seen on the new account. All read one function.

| who | while open | where |
|---|---|---|
| rotation and its go-on words, Codex watch | leave the agent | account-memory.ts:336, 370; rotation.ts:185 |
| doer recovery | leaves the doer | doer-heal.ts:243 (it does not use the account memory) |
| compaction | sends nothing | compact.ts:144 |
| held notes | stay held, go after it | mediator.ts:314 |
| migrate, start | end a pending one and go on; else refuse with one line | after the lock, lead-cmds.ts:129, core/lead-cmds.ts:90 |
| retire | the same, but goes on when unknown (the archive drops a queued switch) | lead-cmds.ts:143 |

A person's own message is never held: Paseo keeps the order. After the move today's rule holds: no keeper moves the agent
for 6 hours unless the account fails.

**Each hold ends.** Pending: after 1 hour, `waited`. A lost reply: `not_taken` after 10 minutes, only when queue and timeline were both
read to the end, the message id is in neither, and the agent rests on its old account. Else it stays unknown and the
holds go after 6 hours, as today for a keeper's move. **Gap**: `messageSeen` (daemon-port.ts:400) says false for "not there"
and for "one did not read". Way: a third answer.

**One move at a time for each Paseo**, in the order asked. A request waits (`other_move`) while another one, a stopped-turn move, a
doer recovery or a keeper's queued switch is under way there; while one is moving, the keepers start none there. **Gap**:
today's guard is for one agent (account-memory.ts:160). Moves of the keepers among themselves stay as they are.

## 4. The look before, the proof after

**Before**, under the lock: the whole check again with fresh room, the facts in the file still true, no turn, no permission
asked, an empty queue. Then the file says moving, and one `switchProvider` goes with the message id. The controller waits for
rest itself, so nothing comes between look and switch but a turn that starts just then; Paseo ends that one first.

- **Gap**: the port tells a profile's permissions (daemon-port.ts:431), not its models and efforts. Way: `listProviderModels`
  of Paseo's client. No answer: refused.
- **Gap**: "accepted: false" is read as not taken (:446). Paseo 0.22.3 can say it with the switch already in the queue. Way:
  look in queue and timeline once before `declined`.
- **Gap**: a switch that fails inside Paseo stays in the held queue, and a person's next message would try it again. Way:
  `withdrawAgentQueueItem` for this one item, only while the agent is on its old account, then `declined`; if that
  fails, unknown.

**Moved** needs all four, else moving, and unknown after 10 minutes:

1. the same agent id, birth time and workspace, on the new account;
2. model, effort and permission as in the file;
3. after Paseo's `provider_switch` item in the timeline: an answer of the model that is no `[System Error]`, and no error on the agent;
4. after that item too: a Mission tool call that ended well.

The switch's one message asks for this: call the Mission tool `road`, then say in one line what you go on with.

**Gap, how the tools are seen**: `tools-came.ts` sees only agents on a host with a credential of home's (:24), forgets at a restart (:33) and
runs only in the rotation's look. It does not see an agent at home, a lead with the plugin, or a doer on its lead's token. Way,
the same for home and host: `timeline` (daemon-port.ts:426) also gives a tool call's name, MCP server and status, and the target
of a `provider_switch`. A doer on its lead's token has the `mission` command and no tools: its call comes home with its id
(lead-mcp.ts:714), noted there. `no_tools` names the cure, a reload by a person; the controller reloads nobody.

## 5. Not covered, and the tests

Not covered: another machine or tool, "move all", undo, taking back a pending request, two controllers on one ledger folder,
a lead moved less than 6 hours ago (the check refuses it). An older release does not know open requests, and forgets that a
person asked (account-memory.ts:129): its rotation may move the agent again.

Made-up daemons, each test red first, no real account:

- **1**: the old lines and exit codes byte for byte; each new answer; the same check id after a new probe, another after a changed
  model, agent or request; an agent and a far caller refused.
- **2**: two taps at once give one file and one switch; a controller stopped after each write and in the call: never a second
  switch; no `rotation` in the config.
- **3**: each row of the table held, then let go; two requests and a rotation on one Paseo, one at a time, another Paseo goes
  on; each hold ends.
- **4**: a turn, permission or message between review and switch; target full, refused, or without the model or mode; replaced lead,
  changed slot; a lost reply that came, did not come, cannot be read; "accepted: false" but queued; a failed switch taken
  out; answer without tools and tools without answer; home, host, plugin, doer on its lead's token.

Read in Paseo 0.22.3's code, not run: the two gaps about its queue and the timeline items. The first step of the build is to see
them on a test daemon with a made-up provider.

## Questions

1. Is `--check` for a doer in the yes that is being asked? It changes a line of today. Without it: leads only.
2. May `--check` say yes to a lead in a turn, with a word that the move waits? It changes an answer of today. I propose:
   not in the first version.
3. Is 1 hour right for a pending request that cannot be taken back?
