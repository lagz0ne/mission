# Contract: move one agent to another account (`mission move`)

Written against main 0a591147, before the code. The human's yes for the new words came on 2026-12-28 (Q59), and the code is on the branch
move-account; it is not live before the human's yes to its install. **Gap** marks what the code of then could not give, with the smallest way. First version: one lead or doer, same tool, same machine; model, effort and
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
Each check reads this agent's queue afresh. A switch or another item still there gives `busy`, even after the provider changes.
An unreadable queue cannot authorize a move. A saved request may wait as `pending/other_move` for a keeper switching this chat.
`unknown/settings` keeps `canRetry:true` for a fresh check. No automatic resend follows.

The code `other` means an open request for this same agent. Doer-3 can move while doer-2 is moving.
Its `requestId` is that of the open one, also in the answer of `--check`: a page that was loaded again, or
another phone, finds it so. A tap whose answer was lost is found the same way, and is never repeated by the page itself. `--status` only reads the file and never asks a daemon (the page asks it every 10 s while one is open).

| state | final | codes |
|---|---|---|
| pending: nothing was sent | no | `queued`, `turn`, `permission`, `messages`, `other_move`, `host`, `guard` (a keeper's rule) |
| moving: the one switch may be out | no | `switch`, `tools` (on the new account, proof not complete) |
| moved | yes | `done` |
| refused: it is on its old account | yes | before a request is saved (`requestId` null, but for `other`): the codes of `--check`, `check` (not what was reviewed), `busy`, `other` (one is open). After: the codes of `--check`, `check`, `models`, `model`, `effort`, `mode`, `declined`, `not_taken`, `waited`, `ended` |
| unknown: being checked, never sent again | no | `reply_lost`, `no_reply`, `no_tools`, `settings`, `other_account`, `gone`; `no_request` for an id with no file; `unreadable` for a file that does not read |

Each text of a saved request is made from its state and code. No text is kept in the file, and none is read from it: a file with a code that
its state does not have, or under another request's name, does not read. A tap is a second one of the same request only when its whole check id, mission, part and
account are those of the saved one; one that is not is `refused`, `check`.

`unreadable` is the answer of `--status` and of a tap whose own file does not read; nothing is written then. `part`, `from` and `to` are empty,
as nothing of the file is believed. A file that reads and is of another mission stays `no_request`. It is a code of `--check` too, below.

```json
{"version":1,"requestId":"move-3f9a0c2b7d1e4a58","revision":0,"mission":"journal/print","part":"","from":"","to":"",
 "state":"unknown","reason":{"code":"unreadable","message":"A saved move could not be read: .account-move-3f9a0c2b7d1e4a58.json. Nobody can move a chat on this machine until that file is right."},
 "canRetry":false,"canUndo":false,"since":"2026-12-27T22:00:00.000Z","stale":false}
```

One such file stops more than its own chat, as nobody knows whose it is: `--check` reads every saved move of the machine, so it says `unreadable` for each
mission there, a tap is refused with `unreadable` (`requestId` null), and an open request waits as `host` until its hour is over. The text is the same in
all three places and names the file. It does not say whom to hold, so the rotation and the other keepers of section 3, and `start`, `migrate` and `retire`, pass over it.

```json
{"version":1,"mission":"journal/print","part":"lead","agentId":"5b1c9d3e-0f2a-4c67-8e14-a9d27b60f3c5","from":"","to":"",
 "checks":[{"code":"unreadable","ok":false,"message":"A saved move could not be read: .account-move-3f9a0c2b7d1e4a58.json. Nobody can move a chat on this machine until that file is right."}],
 "stays":[{"kind":"workspace","name":"This machine","why":"Files, services and container data stay on the same machine."}],
 "canMove":false,"canWait":false,"requestId":null,"until":null,"checkId":"<64 hex>","since":"2026-12-27T22:00:00.000Z"}
```

From the look just before the switch, when the new account cannot take the chat as it is: `models` "The models of the new account could not be
read.", `model` "The new account does not have this model.", `effort` "The new account does not have this effort for this model.", `mode` "The new
account does not have this permission mode." `no_model`, already of `--check`: "The model of this chat is not known." The new account would take its own model then.
`settings`, after the switch: "The chat is on <new account>, but not with the model, effort and permission that it had."

Wrong words: exit 2 and a usage line of their own, before anything else is asked. For all three words, `--check` too: an agent, a sender, a far caller, a tool, or a
program with no terminal that does not say MISSION_HUMAN=1: exit 2, "Only a person can move an account." (The app says it in each call.) The agents' tools
and a linked host's command do not get the word.

At `waited` the person reads: "The move did not start within an hour, so it was taken back. The chat is still on <old account>. Review it
again to move it." The old check id does not work again.

**Time.** The app ends the command after 12 s. So a tap waits at most 3 s for the mission's lock and answers within 10 s in all; when it
cannot, nothing is saved and the answer is `refused`, code `busy`, `requestId` null, `canRetry` true. A tap that was cut off has saved the
whole request or none (section 2), and no switch goes out from the command itself.

**What stays**: `--check` with its words, codes and JSON fields (`agentId`, `canWait`, `requestId` and `until` are added); with none of the three
words still "Moving is not available yet, only the check.", exit 2 (move-check.ts:74); the usage line (:78) to the letter, as the
app reads it.

**`agentId`** of `--check --json` is the full id of the agent that was looked at, or null; it is always there. It is set once the one lead or the one
doer is confirmed, and stays in each answer after that: refused, in a turn, `other`, `read`. The text without `--json` does not have it.

```json
{"version":1,"mission":"journal/print","part":"lead","agentId":"5b1c9d3e-0f2a-4c67-8e14-a9d27b60f3c5","from":"","to":"",
 "checks":[{"code":"other","ok":false,"message":"A move of this lead is open already."}],
 "stays":[{"kind":"workspace","name":"This machine","why":"Files, services and container data stay on the same machine."}],
 "canMove":false,"canWait":false,"requestId":"move-3f9a0c2b7d1e4a58","until":null,"checkId":"<64 hex>","since":"2026-12-27T22:00:00.000Z"}
```

- **Gap, the check id** (:93, :222) holds room and probe times, so each refresh makes another and most confirmations
  would fail. Way: hash only what the person agreed to (mission, part, accounts and logins, server, agent, generation,
  workspace, model, effort, permission) and the agent's last request id, so an old review does not work twice.
- **Gap, doers** (:83): `--check` refuses each doer. Way: the proof that doer recovery reads (doer-heal.ts `assignment`, not exported), and
  `part` is the one that was asked. A yes has the same three rows in the same order (`agent`, `model`, `account`), and the words say doer.
- **Gap, a busy lead** (:147): `--check` says no while a turn runs, so a busy agent could almost never be moved. Way: that answer stays
  (code `running`, `canMove` false, its row the last and only failed one), with a new field, `canWait`:
  true when the turn is the only thing in the way: the other checks run too and add no row. The field is in every answer of `--check`, true
  or false: an answer without it comes from an older command. With true, `from`, `to` and `stays` are filled as at rest. The `checkId` is then the one that
  `--check-id` takes, the same as at rest, and the page can offer "Move after this turn". The request is `pending`, `turn`.
- **Gap, the 6 hours** (:203): `--check` refuses a lead that a keeper moved less than 6 hours ago. For a person that ends. See 3.

## 2. The saved request

`<ledger folder>/.account-move-<16 hex>.json`, mode 0600: ids, the facts agreed to, state, reason, times, the switch's message id (`account-` plus request id, otherwise `unreadable`). Birth time and placement are part of the check id. A stale tap returns `refused/check`.
No secret, no mail address, no chat text. The ledger does not change. The command makes the file once
under the mission's lock: a temporary file, fsync, then a link to the final name, which fails when that name is there. So nobody reads a
half file. After that only the controller writes it, a *pending* one under the same lock, as a retire, migrate or start may
end that one. Each file names the agent's request before it, and so says which of two came later; their times only date them. Contradictory dispatch fields give `unreadable`. Pending and pre-dispatch refusals have no sent, seen, queued or there fields. Moving, moved, unknown and the two post-dispatch refusals (declined and not_taken) require sent. Final states have no queue guard. Only a completed arrival can be moved. A future timestamp proves no elapsed time and can extend a wait or guard. Cleanup removes only a final file at the start of an unbroken chain after 30 days. It keeps the last one of an agent and any links needed by retained history. Cycles or ambiguous histories block review. Even in a broken chain a pending request expires after an hour and a moving one becomes unknown after ten minutes, keeping its hold on that agent until expiry. This keeps confirmations single use: the next check id holds its id, so an
old confirmation is never good again.

A keeper of its own in the controller (made beside lead-mcp.ts:437) looks every 10 s while one is open. **Gap**: the rotation's look
cannot do it, it returns at once with no `rotation` in the config (rotation.ts:184, 407).

After a restart of the controller: **pending** starts from the look again. **moving** was written before the call, so it never
calls again: it looks for the agent on the new account, then for the message id in Paseo's queue and timeline, else
unknown. **unknown** only looks. On restart the accounts memory reconciles a failed release write only against a saved refusal of that exact request, agent, place and account pair. A final request never sends a switch.

## 3. Who holds back

Open means pending, moving, or unknown with the agent not seen on the new account. All read one function.

| who | while open | where |
|---|---|---|
| rotation and its go-on words, Codex watch | leave the agent | account-memory.ts:336, 370; rotation.ts:185 |
| doer recovery | leaves the doer | doer-heal.ts `recover` (it does not use the account memory) |
| compaction | sends nothing, asked directly before its send | compact.ts:144 |
| held notes | stay held, go after it: the mediator's deliveries, the lead's next turn, a message that goes at once | mediator.ts:314, `mailForTurn`; lead-cmds.ts `cmdSend` |
| migrate, start | end a pending one and go on; else refuse with one line | after the lock, lead-cmds.ts:129, core/lead-cmds.ts:90 |
| retire | the same, but goes on when unknown (the archive drops a queued switch) | lead-cmds.ts:143 |

A person's own message is never held: Paseo keeps the order. After the move today's rule holds: no keeper moves the agent
for 6 hours unless the account fails with an agent update strictly later than its last pre-switch update (both timestamps must be valid), and doer recovery keeps to it too.

**The 6 hours and a person.** The rule (account-memory.ts `held`) keeps the two keepers from sending an agent to and fro. It guards
nothing else for a person's move: a switch still in the queue shows in the queue, a stopped-turn move in its own file, a proof that is
not there yet in the open request. One thing it does cover: a keeper's switch that was sent a moment ago and is not in the queue yet.
So a person may move again at once when the last request is final and nothing is under way. Only within 2 minutes of a keeper's
ask (`START_MS`) the answer is no, code `pending`, with `until` giving the next time to check. If the ask is ahead of the clock, check again two minutes from now. For the keepers the 6 hours stay,
and a person's move is written in the memory as theirs, so that both keepers leave it. On restart, saved dispatches restore missing asks even if the memory write failed. Only a matching refusal releases an ask. After a clock rollback a future controller time counts as now for an ask, full window, refusal or limit. It cannot prove room or a fresh list or probe. Seen on the test daemon (12-28): until the
new account has opened, the agent stands as idle on its old account, and only the item in its queue ("dispatching") tells of the switch. Then it is on the new
one as "initializing" with no permission mode, for some 20 ms, and the queue is empty shortly after. So the queue is what the
look before asks, and a missing mode counts only after the 10 minutes of section 4.

**A lost reply to an automatic switch.** Rotation and Codex watch share the message ID, generated handoff, settings and last send time for that agent on that host. Before retrying, they check the queue, timeline and current profile. A matching entry or arrival on the target counts as evidence for the usual six-hour guard. A definite refusal of the first call allows the usual retry. The timeline read goes back to the agent’s last change at the first ask, with an extra hour for clock skew. Without a usable host timestamp the keepers share at most one full scan every ten minutes for that agent, including across restarts. A skipped scan counts as unreadable.

If the profile still needs the same destination and there is no evidence of admission, the keeper repeats the original request with the same ID and payload at its usual pace. A change of destination waits 15 minutes from the last send, including a resend. The same wait applies after withdrawing a repeated switch, or if the original payload is unavailable. This wait applies only to that agent.

Paseo can still be preparing a request while the queue looks empty. If preparation takes more than 15 minutes and the old request arrives after a new ID was sent, the agent can switch twice. Unreadable history holds the agent for six hours from the last send. At that bound the usual checks can allow a new ID, which also risks a second switch if the first request went through. A queued switch still blocks another send. The next look checks where the agent is. We accept that risk because preparing a text prompt normally takes seconds and a six-hour wait could strand the agent on a full account.

**Each hold ends.** Pending: after 1 hour, `waited`. A lost reply: `not_taken` after 10 minutes, only when queue and timeline were both
read to the end, the message id is in neither, and the agent rests on its old account. Else it stays unknown and the
holds go after 6 hours, as today for a keeper's move. `other` ends with them: a person may review and move that agent again. The new look
still refuses while a switch waits in Paseo's queue or the queue does not read, so the old one cannot come after the new one. The old
request stays `unknown` with `stale` true, and nothing looks at it again. **Gap**: `messageSeen` (daemon-port.ts:400) says false for "not there"
and for "one did not read". Way: a third answer. Rotation, account memory, compaction and heartbeat still use visible entries on a partial page. Personal moves require a whole page for arrival or absence. Only a complete search to the start can establish absence. A gap, reset, stale cursor, changed epoch, missing entries or flags, or a tail with newer items leaves a lost reply unknown, even across a clock change. A partial page may still show our message. An unread tail on the new account keeps `moving/tools` until the proof deadline, then gives `unknown/no_reply`. The keeper looks again and can still prove success from a whole tail.

After restart the keeper confirms the server, birth and workspace before using evidence. A mismatch cannot prove absence.
It withdraws a failed item only after confirming the original account again and matching both message id and destination.

**One move at a time for each agent.** Different agents on one Paseo can switch independently.
An open personal request holds back keepers for that agent. A personal move needs its own queue clear and no stopped-turn intent.
A pending recovery receipt, an unreadable receipt or a switch asked for less than two minutes ago also prevents dispatch.
The keeper checks recent automatic calls in memory just before saving. Doer recovery and personal dispatch use the same mission lock.
Seeing a new provider or losing sight of the agent cannot prove its queue clear.

## 4. The look before, the proof after

**Before**, in two steps. The long look holds no lock, so the mission's commands go on beside it: the whole check again, each field of the request held against it
(another one: `check`), then the models, efforts and permissions of the new account and a fresh usage check with its own 5 seconds. Then the last look, in a few calls with 4 seconds for all of them, under the mission's lock: the
file is still the very one that was looked at, the hour is not over, the server's own id is the agreed one, the agent stands as agreed (mission, role, generation, birth
time, workspace, account, model, effort, permission), rests, has no question and an empty queue, and no other move is under way there. What is not so, or does not
read, sends nothing: the request waits as `host` (or `other_move`), and the next look says why. The words of the switch are taken from what was agreed. **Who reads the room, and how old each fact may be:**

| fact | the tap and `--check` | the controller's look before the switch |
|---|---|---|
| which login each account is | the app's list, 10 minutes | the app's list, 70 minutes (10 at the tap and the hour of a request): both must be the two that the person agreed to, else `login`. No list or an older one: `accounts` |
| which login the new account is now | the same list | its own machine: Paseo's usage answer for an agent open on that account names the account; another one: `login` |
| room on the new account | the same list, 10 minutes | the same usage answer, 10 minutes by the time it was observed (Paseo reads it again after 5; the time of a try that was put off does not count). Full: `room`. Remembered full windows still count without rotation (95% threshold) |
| a window that the controller itself read full | until its reset, or a newer reading | the same |
| the controller's own login check | 10 minutes | 10 minutes |

The controller tries the logins for its rotation (or the Codex watch). On a machine with neither, nobody tries them: the check says `probe` there, and no chat can be moved.

The app writes its list only while its accounts page is open, so the controller cannot wait for a newer one. It asks its question at each look, at
most 5 s long, and never makes Paseo fetch out of turn. A missed reading is no refusal: with no agent open on the new account, no answer in time,
a failed reading, no windows, one that does not say how full it is, or no time, the request stays `pending`, `host`, and is looked at again until the hour is over (`waited`).
Paseo keeps who a login is for up to a minute: a sign-in in that last minute is not seen. For the account that is left only the list is compared. Then the file says moving, and one `switchProvider` goes with the message id. The controller waits for
rest itself. After model discovery the keeper reads usage again on the sending connection before taking the lock. Under the lock the gate checks for a switch of this agent, reads the profiles again and checks the login and age of that usage answer.
The last roster for each host supplies the doer order, live lead and assignment together. A change in the selected slot prevents dispatch.
The gate repeats the review of ownership, doer standing, account limits, the roster and queue. It compares the local record, book, probes, memory and
the selected request again without waiting before the write. Changed evidence, expired readings and unreadable requests wait as `pending/host`.
Paseo has no conditional switch. A change after any final read can still race dispatch, including a new turn, permission change or queued message.

- **Gap**: the port tells a profile's permissions (daemon-port.ts:431), not its models and efforts. Way: `listProviderModels`
  of Paseo's client. No answer: refused.
- **Gap**: "accepted: false" is read as not taken (:446). Seen on 0.22.3: it comes with the switch in the queue when the same message id
  is sent again with other words or another account. A cut connection gives no answer, and the switch is queued. Way: look in
  queue and timeline once before `declined`.
- **Gap**: a switch that fails inside Paseo stays in the held queue. Seen: the next message tries it again first, however old it is and
  also after a restart of the daemon, and is not delivered while the new account does not open. Way:
  `withdrawAgentQueueItem` for this one item, only while the agent is on its old account, then `declined`; if that
  fails, unknown. The personal keeper checks what waited behind it even with rotation off. The saved reminder follows the original agent on the old account independently of the request state, even after six hours or a restart. The final queue read before withdrawal names the held messages behind that switch up to the next switch. Only those ids go in the reminder. If their ids cannot be read, no reminder is kept and the next ordinary message frees the mail. While the switch remains or a retry cannot read the queue, the reminder stays. Once the switch is absent, the keeper retires the reminder without promoting anything if no original held messages remain. Otherwise it checks the whole queue twice, the second time immediately before promotion. Paseo opens the entire inbox on promotion, so any other message keeps the reminder and all the mail held. A Stop after the final read can still race with promotion. This never changes the move status.

**Known limit.** If the disk accepts no write of the mail reminder and the controller crashes after withdrawing the failed switch but before releasing the mail, the next controller has no reminder to retry. The chat stays on the old account. A saved refusal shows `refused/declined`. If the crash also prevented that save, the move may still show `moving` or `unknown`. Messages can remain held in the chat's queue with no separate warning in the move status. After confirming the failed switch is out of the queue, send an ordinary message to that same chat. The next message lets the held mail go on the old account.

**Moved** needs all four, else moving, and unknown after 10 minutes:

1. the same agent id, birth time and workspace, on the new account;
2. model, effort and permission as in the file;
3. this request's own switch: its message, by its id, is out of the queue and precedes exactly one switch in the same 200-item timeline tail. A missing boundary leaves the result unproved. After Paseo's last `provider_switch` item there, which is to the new account: an
   answer of the model that is no `[System Error]`, and no error on the agent;
4. after that item too: a call that ended well of a tool of the server `mission`, or of a `mission_` tool of the server `paseo`.

A chat that came there in another way (by hand, while the switch was lost) is not moved: it stays `unknown`, `no_reply`.

The switch's one message asks for this: call the Mission tool `road`, then say in one line what you go on with.

**Gap, how the tools are seen**: `tools-came.ts` sees only agents on a host with a credential of home's (:24), forgets at a restart (:33) and
runs only in the rotation's look. It does not see an agent at home, a lead with the plugin, or a doer on its lead's token. Way,
the same for home and host: `timeline` (daemon-port.ts:426) also gives a tool call's name, MCP server and status, and the target
of a `provider_switch`. A doer on its lead's token has the `mission` command and no tools: its call comes home with its id
(lead-mcp.ts:714), and is noted there once it went well, only if it began after this controller observed the switch. Restart loses that observation. `no_tools` names the cure, a reload by a person; the controller reloads nobody.

## 5. Not covered, and the tests

Not covered: another machine or tool, "move all", undo, taking back a pending request, two controllers on one ledger folder.
An older release does not know open requests, and forgets that a person
asked (account-memory.ts:129): its rotation may move the agent again.

Made-up daemons, each test red first, no real account:

- **1**: the old lines and exit codes byte for byte; `canWait` in a turn alone, not with a second thing in the way; `other` with its id; each new answer; the same check id after a new probe, another after a changed
  model, agent or request; an agent and a far caller refused.
- **2**: two taps at once give one file and one switch; a controller stopped after each write and in the call: never a second
  switch; no `rotation` in the config.
- **3**: each row of the table held, then let go; independent agents on the same Paseo can switch while the same agent stays protected in both directions.
- **4**: the list older than 10 and than 70 minutes, a changed login in the list and on the machine alone, a full account that the list shows with room, each missed reading;
  a turn, permission or message between review and switch; target full, refused, or without the model or mode; replaced lead,
  changed slot; a lost reply that came, did not come, cannot be read; "accepted: false" but queued; a failed switch taken
  out; answer without tools and tools without answer; home, host, plugin, doer on its lead's token.

Seen on a test daemon (Paseo 0.22.3, made-up provider, 12-27): the two gaps about its queue, the `provider_switch` item in the timeline,
and that `withdrawAgentQueueItem` takes one switch out and the next message then goes to the old account.

## Decided

The lead, 12-27: `--check` for a doer is in the first version, and in the question to the human; `canWait` and its check id; 1 hour; no code
of the move before the human's yes and the lead's word.


## Known limits

- After a failed memory write, a full window known only to the running controller can be missed by a personal move.
- A damaged full-window entry can be skipped while the rest of the file still reads.
- Contradictory timeline cursors from a faulty daemon can give false proof of arrival or absence.
- A damaged request can report a revision too low for its state.
