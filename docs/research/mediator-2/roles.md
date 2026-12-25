# Mission roles: the final (mission/mediator-2)

Joined from fable's and astra's reviews (12-22 04:11), on the human's words of 12-22 03:0x, 03:2x and 04:1x.
Both picked option 1: the lead may act for the human inside the grants. Our focus is delivery and speed.

## Levels

Four levels. Each level holds every power of the levels below it.

| Level | Adds, within its own mission |
|---|---|
| 0. Anyone (a helper, another mission) | Read: road, ledger, rules, who, status, board (no --verify). A helper logs to the one stream it was given. Another mission's lead sends to the lead. |
| 1. Doer | A note on any leg of its mission. Takes the next ready leg with now: a leg that exists, is next, has its waits done and has no owner. One atomic step: one doer wins. now never adds or moves a leg: no new id, no --after, --waits or --under. On a leg it owns: open, log, close (and open again after a failed close); report ready for check with the SHA after a passing check. No mail or done. Continue only on independent assigned work. Stops on a block, an ask leg, or no ready leg. |
| 2. Lead | All of the road: leg add, next, cut, ask, --waits, done after [review](manager-tool.md); ledger --verify. send, inbox. mission doer start, stop, replace (stop and revoke first), set model, effort and mode inside the grants. Interrupts its doer. Answers a doer's permission prompt only when the grants cover it; each answer is a decided: note. Start with one doer. Add a second and a third only for independent ready legs. Give each a distinct reason on the Doer line and a separate worktree and branch. |
| 3. Human | A grant or a mode above the cap. Lift a Must not. go-live, retire, "send at once": a held message that skips the 10-min window (not the mail flag --now, which a lead may use). A prompt outside the grants comes as an ask leg that carries the pending action. |

The owner of a leg is the writer of its winning now line. No assign step.

## Grants

Grants = the mode cap in the config file + part 5 of the doer brief (what needs the human's yes).
Example cap: doerModes: ["auto", "acceptEdits"]. A mode above the cap is an ask leg.
In Claude auto or explicit auto-review, check each tool request against the brief and give a reason to allow or deny it. This includes paths outside the worktree, unresolved paths, symlinks and remote paths Mission cannot verify. Resolve profiles on the doer’s daemon. Codex auto means Default Permissions. Keep worktree safeguards for it, other modes and unknown or conflicting providers. Escalate unresolved and remote file paths in those cases. Part 5 of the brief continues to reserve actions for the human.
The lead cannot widen the grants by changing the doer's mode.

## How mission knows who calls

- Every agent has PASEO_AGENT_ID in its env. mission looks up Paseo's record of that id: role, mission, and who made it.
- The role is fixed at launch by who made the agent: mission start makes a lead; mission doer start makes a doer; the Doer: line names one. A label an agent sets on itself proves nothing.
- Levels 0 and 1 (read, work): env id + Paseo's record. A wrong write is one append-only line with its writer: easy to see and undo.
- Levels 2 and 3 (steer, gate): only through the daemon's id (the mission tool at home: server/plugin.ts gets agent.id from the daemon) or the far token. The CLI in a shell refuses them for an agent and names the tool to use.
- No agent id: the human only at a real terminal. Else level 0. (Today no id passes every check: src/mission/ctx.ts:309, server/core/ctx.ts:184.)
- Every refusal is one line with the next step, e.g. "mission: a doer cannot cut a leg of mission/mediator-2. Put it in your report to the lead."
- All agents at home run as one Unix user, so this is a guard rail against drift, not a wall against a cheat. The far x-mission-doer header only narrows a call; do not call it proof.

## Worktrees

- The lead and the first doer share the mission's worktree. The lead mostly reads.
- Use `--second "<why>"` with one active doer and `--third "<why>"` with two. The additional branches normally end in `-d2` and `-d3`. After a stop, use the new Doer line printed by the command. The surviving agents keep their worktrees. A new doer fills an available tree.
- Stop removes a sibling tree only when it is clean, merged and unoccupied. Otherwise it stays for the next doer.
- An already placed doer on another host under a home lead needs a [separate credential](home-lead-remote-doer.md). It counts toward the same limit of five. Deployment awaits approval.
- A worktree is no wall for roles: same Unix user, and the ledger is outside every worktree.
- A far mission (its lead on another host; doer-far, far-doer.md): the first doer works in the lead's workspace on that host.
  `mission doer start` runs it there from home, labelled as the lead's child (`paseo.parent-agent-id`). Doers two to five
  work each in a worktree of their own on that host, with the same checks as at home (crew.md).

## Beside the table

- Start each doer inside the cap with Claude auto or Codex auto-review: the fastest prompt is one that never shows.
- One "Waiting on you" list: ask legs and prompts outside the grants, for all missions. It changes CLI output: needs Duke's yes.
- A doer idle past the cache lifetime with a big context is replaced; the new one starts from the brief and the Memory block of memory.md.
- A word from the human to the doer is saved once as a human: note (memory.md).

## Later (its own leg)

Astra's end state: every ledger write behind the controller, a revocable token for each session, far doers too.
It needs each agent out of reach of the ledger file. Today only an isolated lead has that.

## Not changed

JSONL format and old ledgers; command names and bash output, except the new mission doer command (needs the human's yes, written in the handoff).
