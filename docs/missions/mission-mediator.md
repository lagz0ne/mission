# Mission: mission-mediator

Goal: messages between leads go through a mailbox. A lead's note folds into one delivery per window, so it starts a
receiver's turn far less often. The human's word and urgent notes go as today. Lean first: nothing is dropped or
blocked; a note only waits, at most one window plus the rest of the receiver's turn.

Why (the human, 2026-12-17): mission-to-mission talk is too direct and too chatty. Each message costs the receiving
lead a turn, burns tokens and breaks its flow. Then: measure first; keep it lean and correct; astra (codex) and fable
(claude) review the concept, and when both agree, go.

State: agreed (2026-12-17 14:55 UTC). astra (codex/gpt-6.3-astra) and fable (claude-fable-5-2) both AGREE after three
rounds; the human's word 14:46: "those two agreed then we can go". This is also the yes for `--fyi`, `--now`,
`mission inbox`, the `held` status and the new lead rule lines.

Quiet mail (the human, 2026-12-23: "Let's not having mission interconnection unless it is improving the velocity,
otherwise let those wait in queue, strictly prohibit no ack"; leg quiet-mail of mission/mediator-2). This replaces
the window of Design 3 and the `--fyi` rule of Design 4, and the "no ack filter" of Design 8:
- With `mediator: on`, a plain or `--fyi` note never starts a turn and never breaks into one. It goes with the
  lead's next turn, whatever starts it: the Claude Code prompt hook (`mission-hook prompt`, a `delivered` line with
  `via: "turn"`), or the same Paseo message as a `--now` note or the reporter's word (`with: <its id>`). Not the human's steer: it joins
  a running turn. The three take notes under one mail lock of the ledger, so one takes a note, once.
- Only `--now` wakes a lead: to unblock a leg, either side's, or to stop harm.
- `mission send` refuses a text that is only an ack ("thanks", "ok", "got it", "noted"). A text with a fact, a sha,
  a path or a question goes. The reporter's notes and the human's word are never refused.
- The Mailbox block asks for no answer; its last line: reply only if it unblocks work. No acks.
- Kill switch (`off`, `shadow`): what waits goes out once, now `--fyi` too. A Codex lead, a far lead and a lead
  in a private home have no prompt hook: their notes wait for a `--now` note, the reporter's word or `mission inbox`.

## Today
- `mission send` calls Paseo at once (`src/mission/lead-cmds.ts:684-724`): to an idle lead it starts a turn.
- Only the reporter's sends get a ledger line (`lead-cmds.ts:713`). A same-host lead send carries no sender mark, and
  Paseo's timeline row keeps no source: it reads like the human's message.

## Baseline (2026-12-17 00:00-14:52 UTC, `scripts/interruptions.ts`)
Paseo's timeline and the leads' Claude transcripts, read only. Each message is matched one to one with its transcript
turn; usage counted once per API message. Cost in input-token units at list-price ratios (cache read 0.1, cache write
1.25, output 5). Overhead = the turn's first call (the read of the context); the rest is work, which folding keeps.
One box, one day: rough.
- 165 messages from leads on another host (the only marked lead sends), to 9 leads; 79 came to an idle lead.
- Each started its own turn: median 4 tool calls, 21 s, context 179k. 22.3M units in all, of which 4.5M overhead.
- The human's messages (and unmarked same-host sends): 149, 38.8M units.
- Folded per receiver (a window opens at the first message): 86 deliveries at 15 min (-48%), 68 at 30 min (-59%).
- Not shown by this data, so not claimed: which messages ask something, which are bare acks, which are replies.

## Design
1. The human's word (from the reporter, as today) and `--now` go straight to Paseo, as today. Never held.
2. Any other send (fold) appends a `msg` line to the receiver's inbox in the ledger and returns `held`.
3. The mediator, plain code in the home daemon (it already owns far leads' sends through the shim), keeps one window
   per receiver: it opens at the first pending fold note and closes 15 min later. At the close it makes one queued
   send (`server/daemon-port.ts:96`): Paseo holds it to the end of a running turn, or starts a turn for an idle lead.
   No busy check and no turn-end hook (both reviewers: a race, and it shares the road nudge's hook). A note that comes
   after the close opens the next window.
4. `--fyi` opens no window. It rides with the next delivery to that receiver, or waits in `mission inbox`.
5. One delivery is one block: the count, then each note, first in first out: sender, age, text, and the line to
   answer with. Rule line for leads: use `--now` only when waiting 15 min costs more than a turn (a stop: the
   receiver is about to do harm; a blocker with no other work). The answer to a `--now` ask is `--now`.
6. Durable and idempotent: the `msg` line is written before send returns. Before a dispatch the mediator writes a
   `batch` line (its id and the notes in it); `delivered` means Paseo accepted it, written after the send returns.
   A retry sends the same batch with the same id, never a new mix. Unknown, checked in the deliver leg: whether
   Paseo's send takes our message id; if not, the batch id is in the text and a retry first looks for it in Paseo's
   timeline. Windows are rebuilt from the ledger when the daemon starts. Shadow lines can never be dispatched.
   Delivery is exactly once per lead (a retry reuses the batch id; Paseo answers "duplicate") and at least once per
   mission across a lead change: a new lead may get a note the retired one also got. Batch sends never revive an
   archived lead (`unarchive: false`).
7. Every send is marked with its sender, same host too ("(from the lead of p/s)").
8. No holds, no drops: no pair guard, no mute, no ack filter. `--now` is counted per sender; the board shows it.
9. Kill switch: `mediator: off` in the config file. Sends go direct; what waits goes out once, one block per lead;
   `--fyi` notes stay in the inbox and wake no one.

## Outcome we expect (against the baseline, same traffic)
| What | Baseline | Pass at |
|---|---|---|
| Turns started by lead messages (distinct turn ids) | 165 | -40% or more |
| Their overhead (first calls) | 4.5M units | -40% or more |
| Their whole cost | 22.3M units | measured and reported; work stays |
| The human's word and `--now`: extra wait | none | 1 turn at most (a block may be queued ahead) |
| A fold note: wait to Paseo's acceptance, p90 | none | 30 min or less |
| Idle leads woken by `--fyi` | n/a | 0 |
| Lead sends with no sender mark | all same-host | 0 |
| Notes lost (fold or `--now` with no `delivered` 1 h after its window closed; `--fyi` excluded) | n/a | 0 |
| Share of `--now` | n/a | reported; under 20% |

## Done when
1. Baseline measured (above), and the same script measures each later stage.
2. `mission send`: sender mark, inbox lines, `--fyi` and `--now`, direct path for the human and `--now`.
3. The mediator: windows, one queued send at the close, the block, idempotent batches, restart; tested on a fake clock (golden cases).
4. `mission inbox <p/s>` lists what waits.
5. Rollout (the human, 2026-12-17 ~16:00: "No need to shadow, apply right off, announce to running missions as
   needed it wait till compact"): mediator "on" for all leads at once, after the deliver leg's cross-review. The lead
   rule lines reach each lead at its next compaction (the SessionStart hook gives the rules again); only the leads
   that send most get a `--fyi` note now. Kill switch as Design 9. Proof: one live day, each Outcome row at its Pass
   value, per message against the 12-17 baseline (no shadow traffic to compare with: rough).

## Out (a later mission, if the numbers ask for it)
- Interests: watch, unwatch, topics, path watches, mute (the human's idea, 2026-12-17; both reviewers: later; `--fyi`
  covers the measured status pushes). Pair guard, ack filter, delivery inside a running turn by hook.
- Paseo's own queue; subagent messages; ship notices and plugin nudges.

## Rules (as for mission/bin)
- Build on the Tinker binary (`src/mission`, `cmds/mission.ts`); `tinker check` says OK. Bench every change
  (`scripts/bench.ts`, median of 10). One small commit per change; a codex cross-review before a leg is done.
- New flags (`--fyi`, `--now`), `mission inbox`, the `held` status and the lead rule lines need the human's yes.

## Must not
- Write a secret, a token, a host name, a home path, a user name or an email in a file, a test or a commit.
- Change the live tools in `~/.local/bin` or `~/.claude/settings.json` without the human's yes.
- Hold or drop the human's word or a `--now`.
