# Memory and decay: Projects memory vs the mission ledger

The human, 12-22 02:4x: "memory and decay, which is the most important part of the projects model, we'll need to learn,
our mission ledger can be a good tooling for that".
The human, 12-22 02:5x: "Mediator doesn't and shouldn't be too talkative but memory should be acquired for such".

Source: https://code.claude.com/docs/en/claude-projects (read 12-22 02:52 UTC). Ledger counts: mission/mediator-2,
12-22 03:00 UTC, 586 lines.

## 1. What Projects remembers, where, and what decays

Projects keeps three kinds of memory.

- **The goal.** One line, set in the New project dialog or later in **Project settings > Memory**. "Claude in the
  conversation works toward it." The settings table calls it "Initial goal".
- **Project memory.** "Notes Claude keeps about the project, such as requirements, decisions, and pitfalls, stored as
  files. Every cloud thread reads the index file `MEMORY.md` when it starts and opens the other files when it needs
  them."
- **Instructions and `CLAUDE.md`.** Rules set once. They reach new threads, not running ones.

Who writes memory:

- The human asks: "Ask Claude ... to remember a requirement, a decision, or a pitfall, or to forget one."
- Claude writes on its own: "Claude saves preferences like these to project memory on its own and follows them in later
  cloud threads."
- A correction must be said twice: "when you correct a thread, also tell Claude to remember the correction: it goes
  into project memory and later cloud threads start with it."
- The human edits it: "Read the files, or delete any except `MEMORY.md`, in **Project settings > Memory**."

What decays:

- **The conversation.** "Threads compact automatically, and the conversation works from recent messages, recent
  threads, and project memory rather than its full history. Put anything Claude should remember in project memory."
- **Threads.** "Resolved: Threads marked done: by you ..., by Claude once you've taken the last step ..., or
  automatically after a week with no activity."
- **Not memory.** Memory files stay until the human or Claude deletes them. Nothing ages out on its own.
- A gap: a thread on the human's own computer "Starts with the project's instructions, but not with its memory files
  loaded".

The lesson: talk decays, memory does not. Memory is small, curated and read at every start. The full history is not
read.

## 2. What a lead and a doer recall today, and what they lose

| Moment | Lead gets | Doer gets |
|---|---|---|
| Session opens | Its rules in the system prompt (server/lead-hooks.ts leadPrompt). It is told to run `mission road` and `mission ledger`. A new generation reads the handoff page. | The lead's brief. Its rules text from the page. |
| After a compaction | The SessionStart hook, matcher `compact` (server/lead-shim.ts:140): the road, the open streams, the rules (server/core/hooks.ts sessionStartHook). | Nothing. The hook takes `role=lead` only (leadOf, server/core/hooks.ts:11). The doer has only Claude's summary. |
| A leg goes now | `mission leg <x> now` prints that leg's notes. | The same, if it runs the command. |

The two match Projects in part:

- The handoff page is our `MEMORY.md`: small, curated by the lead, read by a new lead.
- Ledger notes are our memory files: kind by prefix (human:, decided:, found:, dead end:, how:, evidence:).
- A done leg is a resolved thread.

What they lose:

- **Notes of done legs.** The hook shows the road and open streams. The road folds done legs ("… 30 more done legs").
  It shows no notes.
- **The human's words to the doer.** Today they reach no ledger line. They stay in the doer's chat and decay with it.
- **The doer's memory after a compaction.** No hook runs for it.

Real example, mission/mediator-2 at 12-22 03:00:

- The ledger has 61 human: and decided: notes (9,679 chars). All 61 are on done or cut legs.
- So a lead woken by a compaction now sees none of them.
- One of them, on leg doer (done 12-21 13:41): "human: (12-21 13:01) only one main doer; the mission lead is the
  talker/mediator, interruption free; the doer needs longer attention".
- At 12-22 02:5x the human changed it: "At most 2 doers". Only the handoff page has the new word, because the lead
  copied it there by hand. The ledger has no line that says the old note is replaced.
- The doer (this agent) was compacted on 12-22 near 00:30. Its summary kept the human's rules only because the doer had
  listed them itself. Nothing came from the ledger.

## 3. Proposal

Keep the JSONL format. A note stays a `kind: "note"` line. Its kind is its prefix, as now. Age comes from `t` and
from the last state line of its leg. Nothing is deleted. "Ages out" means it leaves the recall text, not the ledger.

### What never decays

- **human:** Every one, on every leg, all mission long. One line each, cut at 200 chars.
- **decided:** Every one, all mission long, the same way.
- A newer human: note can replace an older one. It starts with `(replaces MM-DD HH:MM)`. Recall then shows only the
  newer one, with "replaces 12-21 13:01".
- A budget keeps recall small: 16,000 chars (about 4k tokens, 1% of a 400k window). Past it, the oldest decided: lines
  fold first, into one line with the command that shows them. human: lines never fold. Today's ledger needs 9,679.

### What ages out, and when

| Note | In recall while | Then |
|---|---|---|
| found:, how:, evidence: | its leg is now, next or ask, and 24 h after the leg is done | `mission leg show` only |
| dead end: | 7 days from when it was written, leg open or not (Projects' week) | `mission leg show` only |
| msg, delivered, batch (mail) | never: mail is talk, not memory | the ledger only |
| step, claim, free, closed streams | never: the road and the open streams already say the state | the ledger only |

### What is recalled on wake (filled in)

The SessionStart hook adds one block after the road and before the open streams. A lead of mission/mediator-2 would
see this at 12-22 03:05. The lines are real ledger lines, cut here; the hook cuts at 200 chars:

```text
Memory of mission/mediator-2: the human's words and the decisions, all legs, newest first. They do not decay.
  12-22 03:00 mobile-ux  human: 12-22 02:5x: 'yes, I think that'll be a better one. The main reason is most of the time I may not care about the doer, but I'll want to see them when I need to'
  12-22 02:52 mobile-ux  human: 12-22 02:4x: main chat links to the thread and helps back to the main; inner lead↔doer and peer messages marked and shown in a quieter way
  12-22 02:25 pair       human: 12-22 02:1x 'okie, now bugee and app are back' (the app shows one lead each again)
  12-22 02:13 live-6     human: 12-22 02:12 'ok, let's go live'. evidence: dist/mediator-2/golive-6.out (exit 0)
  12-22 00:20 pair       decided: (lead 00:20) the flake does not block the ship; interrupt the doer: push if that test is the only failure
  ... 55 more lines like these, down to:
  12-21 08:03 page       human: (12-21 08:03) normal mission can also be turned to mediator based on demand
Fresh: open legs, and legs done in the last 24 h. dead end: for 7 days.
  12-22 02:52 mobile-ux  evidence: dist/mediator-2/mobile-pair.html
  12-22 02:28 pair       found: mission/app 12-22 02:3x: lead-dup live in src-41f59ef. Cause: the mission daemon links the beside daemon (smith) as a far host, ...
  12-22 01:24 pair-exits evidence: dist/mediator-2/tinker-exits.txt (full npx tinker check OK on 197fa214; ...)
  12-22 01:21 day-count  found: work/perf 12-22 01:2x: doer 3267081e gone, not archived by perf; perf has no build leg ...
More: mission leg show mission/mediator-2 <leg>
```

The rest of the hook text stays as it is.

### How the human's words to the doer reach the lead

- The doer writes each word the human says to it as a note on its leg, at once, before it acts:
  `mission note mission/mediator-2 memory-decay "human: (12-22 02:55, to the doer) '<the words>'"`.
- The doer sends the lead no message for it. This keeps the mediator quiet.
- The lead sees it in the Memory block on wake, marked "to the doer".
- The doer's finish report adds one line: "human: notes since your brief: 1 (mission leg show mission/mediator-2
  memory-decay)". The lead reads the note when it reads the report.
- Later, mission/app can write the note itself when the human sends in the doer's chat. Then the rule is a fallback.

### How a fresh doer starts from it

- The hook runs for `role=doer` too. After a compaction a doer gets its leg, the Memory block and its open streams.
- A new doer's brief from the lead says: run `mission leg show <key> <leg>` and read the Memory block first.
- The doer has no road duty, so its block has the same Memory and Fresh parts, and no rules text.

### What needs Duke's yes

- The new hook block changes the hook's output. The hook is not a CLI command, but the bash hook printed the same
  text. The lead should write the yes in the handoff file before it ships.
- The doer rule line ("write the human's words as a human: note") changes `mission rules` output. The human's 02:5x
  words on backward talk may count as the yes. The lead decides.
- No new command name. To read the block on demand: a flag `mission road <key> --memory` (a flag on a command that
  exists). It changes CLI output, so it needs the yes too. It is optional: the hook works without it.

## 4. A check that can fail

- **test/memory.test.ts** (both cores, one golden). A ledger fixture and a fixed clock. The recall text must:
  - show a human: note on a leg done 30 days ago;
  - show a decided: note on a cut leg;
  - not show a found: note on a leg done 2 days ago, and show one on a leg done 2 hours ago;
  - show a dead end: of 3 days, and not one of 8 days;
  - show a "to the doer" human: note with that mark;
  - show no msg, delivered or batch line;
  - show the newer of two human: notes when the newer says `(replaces ...)`, and not the older;
  - past the budget, fold decided: lines and keep every human: line.
- **The hook test.** `sessionStartHook` for an agent with `role=doer` gives a non-empty text with the Memory block.
  Today it gives "". So this test fails now.
- **Live proxy.** scripts/notes-read.ts already counts which shown notes come back in the next tool calls ("used").
  It reads the hook as `via: "hook"`. After the change, the human: lines shown by the hook are read the same way. A
  rough target: the used share of hook notes does not drop below that of leg cards.
- **One probe.** After a /compact of a lead, ask it: "how many doers may a mission have?". Right answer: at most 2,
  a second with a reason. The answer must come from the Memory block, not from a search.
