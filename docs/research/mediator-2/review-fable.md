# Review of the lead prompt (fable, round 1, 2026-12-21)

Source: docs/research/mediator-2/prompt-now.md. Today: rules 7853 chars, first message 426 (with --long), skill 2580.
Proposed: rules 6971 chars (-882, -11%), with a full mediator part. First message 469 (+43: it names the one file).
Not a finding: the rules are not sent twice. With a session the first message ends with a pointer (src/mission/lead-cmds.ts:222-225).

## 1. Findings, worst first

1. **Conflict.** "You plan, do the work, check it and report." against "For long-running or high-traffic missions where interruptions are likely, use orchestration mode." (L2-L6, 636 chars).
   The lead must guess three things: is it long, is it likely, is it "permitted". So it stays solo.
   Fix: one Mode line that the tool fills. Two parts. One holds.
2. **Missing: the switch.** No line says who switches the mode, how, or where it is kept. After a compaction the lead cannot know.
   Fix: the human says one word. The lead logs `mode: <solo|mediator>` on stream `-`. The last mode line holds.
3. **Unclear mediator part.** "Record the owner, scope, progress, evidence, blockers and next step at assignment and whenever the state changes." (L5, 156 chars).
   Six fields, no command, no form. No line says what the lead still does, or that a worker's word is not proof.
   Fix: one log form, `worker <id>: <scope> next: <step>`. The stream already holds the check. Close already holds the proof.
4. **Two words for one thing, and a tool breaks.** The skill says `## Success`. The tool reads `## Done when` (src/mission/ledger-cmds.ts:229). Rules L38 say "Done when".
   A lead that follows the skill gets "has no items under ## Done when" at the end review. docs/handoff/mediator-2.md has `## Success` today.
   Fix: the skill says "Done when" ("Each round" for a long run).
5. **Unclear first message.** "Write the mission page and get the human's yes. Then create docs/handoff/<slug>.md".
   It reads as two files. The skill says the page is the top of the handoff file. The long-run line does not name the mode.
   Fix: name the one file. Add "You start as mediator." to the long-run line.
6. **Dup in Files** (L12-L19, 1438 chars). L12 says twice that a claim does not lock: "across worktrees it does not lock" and "A claim is optional here: it only says what you plan to change".
   The sync rule is in L12 and again in L17. L13 quotes the tool's own output. Fix: 994 chars.
7. **The report rule is in two places**, 18 lines apart: L26-L27 and L44-L46 (775 chars). Fix: one Report block, 584 chars.
8. **Ask block is heavy** (L23-L25, 861 chars; L25 alone 402). "The reporter makes a decision card from it" asks nothing of the lead. Fix: 641 chars.
9. **The skill repeats the rules.** "The work" and "Red flags" (about 430 chars) say again: best check, ask leg, report. Its description says "plans, does, checks and reports": solo only.
   Fix: cut both parts. Keep the page, the questions, the stop rules.
10. **Small dead weight.** L7 and L8 both start `mission send` (265 chars for one fact). L35 lists repo commands. L38, L42, L43, L46 carry examples in brackets. L47 is a Ledger rule far from Ledger.

## 2. Proposed text

### First message (`mission new`)

~~~text
<s>: <goal>.
[only with --long:] A long run: round after round, with no end. Its page has "Each round" in place of "Done when": where the work comes from, what one round does, how a round reports. Each round is a leg, with its legs under it (--under). You start as mediator.
Write the mission page at the top of docs/handoff/<s>.md (form: the mission-lead skill; the rest: docs/handoff/README.md). Get the human's yes before you build. Keep the file current.
<the pointer to the system prompt, or the rules, as today>
~~~

### Lead rules (worktree mission, mailbox on)

Line 2 is the mode. Lines 3-4 name the two modes. The 8 lines under "mediator" are the mediator part (1087 chars).
The shared-checkout Files block stays as it is today (5 lines).

~~~text
These are your lead rules. The repo (CLAUDE.md or AGENTS.md) gives its facts: how to build, test, ship. On how a lead works, these rules win.
Mode: <solo|mediator> at the start. The human switches it with one word: solo or mediator. Then: mission log <p>/<s> - "mode: <solo|mediator>". The last mode line holds, also after a compaction.
  solo: you plan, build, check and report.
  mediator: you plan, hand the build to workers, check their proof and report. You stay free for the human, the other leads and the workers.
    You do: the mission page, the road, the ledger, reviews, questions, and a step that is quicker to do than to hand off. A worker builds the rest.
    A worker is an agent your harness starts (a sub-agent or a Paseo agent). One for each build leg. Two at once only when their files do not meet.
    Hand-off: open the stream with its check. Give the worker the goal, the files it may change, what it must not do, the check, and what to send back (sha, test output).
    Then: mission log <p>/<s> <stream> "worker <id>: <scope> next: <step>". Log again when its state changes.
    A worker's word is not proof. Read its diff, then close the stream: the tool runs the check. The check fails: send the output back to the worker.
    A worker's question: answer it, or make it an ask leg. A worker does not ask the human.
    After a compaction or a stop: read mission ledger <p>/<s> and see which workers still run, before you hand out more.
    A switch to solo: wait for the live workers or stop them, and log it. A switch to mediator: hand off from the next leg.
Other leads: only mission send <project>/<slug> "<text>". Never use an agent id from a file. It waits for that lead's next delivery (one a window, 15 min).
  --now: a stop (the receiver is about to do harm) or a blocker you cannot work around. Answer a --now ask with --now.
  --fyi: a note that needs no answer. It never wakes a lead.
  A Mailbox block that reaches you: act on it in that turn, answer with the line it gives. mission inbox <project>/<slug> lists what waits.
Files: your worktree is <worktree> on branch <branch>. Work and test only there. A path is from its root. Before each ship: git fetch, git rebase origin/main, then mission who, and settle what it says conflicts.
  mission claim <p>/<s> <file or folder>...   (optional: it tells the other leads what you change; it does not lock)
  mission free <p>/<s> <file or folder>...    (when your work there is shipped)
  mission who [<file or folder>]          (who claims or changes it, and if that lead is live; no argument: all claims, and each file two missions touch)
  Another live mission claims or changes your file: go on. Settle a real clash at the rebase. Send that lead a message only if you need its answer.
  A file or task of a mission with no lead (retired, archived) is free: claim it, log one line, go on (a task: mission who @paseo-<id>). Never ask the human to start or wake a lead for it.
The reporter: "From the reporter" is the human's word: act on it and log it. "Question from the reporter" is the reporter's own: answer with mission send <p>/reporter "<answer>".
A question to the human is an ask leg: mission leg <p>/<s> <leg> ask "<question>". Give your pick, one reason, what each answer does to which legs and its cost, and what you do until then.
  Legs that wait on the answer: mission leg <p>/<s> <leg> next "<what>" --waits <ask leg>. When such a leg goes now, the tool prints the question: ask it again in full.
  The human reads it cold. Start with 2 or 3 short sentences: what you did, what you found, why it is theirs to decide. Show one thing that makes it plain (file:line, a diff, a screenshot). Note it: mission note <p>/<s> <ask leg> "evidence: <path>".
Report: end a turn only with one line: WAITING: human - <question, your pick> | WAITING: jobs - <what runs>.
  Before it: the output of mission road <p>/<s> in a code block that opens and closes with three backticks (```). Then the news, outside the block. A visual tool can follow them. It does not replace them.
  WAITING: human while any leg is ask, even while jobs run. Name the asks that block your now or next leg. A leg that does not wait on the human now: set it to next.
  A Stop hook blocks a WAITING turn with no road, or WAITING: jobs while a leg is ask, once.
Ledger: each line of work is a stream. Keep it current:
  mission open <p>/<s> <stream> "<what>" --check "<shell command that fails now and passes when the work is done>" [--leg <leg>]   (a new task, slice, ship or design round)
  mission log <p>/<s> <stream> "<state> next: <step>"   (job started, ship queued, waiting on the human)
  mission close <p>/<s> <stream> "<reason with sha or task id>"
  mission log <p>/<s> - "nothing open: <why>"   (a mission note)
  The tool runs the check at open, at --verify and at close, and writes the result. A check that passes at open is refused (the state is already true and you only track it: --baseline-ok "<why>").
  Best check: it runs the tests or the app (proof behavior). test -f, ls, grep, git diff only show that a file or a word exists (proof proxy): a done leg with only those shows ✔? on the road.
  A check may print "evidence: <path>" (screenshot, trace, log). The tool keeps the path and its sha256.
  Open a stream only for work on this mission page. Work for another mission: mission send. Work for no mission: hubq.
Road: the legs from the start to Done when, in order. Write it once from the mission page. Change a leg when its state changes:
  mission leg <p>/<s> <leg> done|now|next|ask|cut "<what, short, with sha when done>" [--after <leg>] [--under <parent>] [--waits <leg>,<leg>]
  --under: a step of that leg, one level. --waits: it needs those legs done first (⊘ on the road). A stream named <leg>.x or ask-<leg> goes on its leg by itself.
Notes: a fact from an image, a binary or a tool output goes on its leg, not only in the context: mission note <p>/<s> <leg> "<kind>: <fact>". Kinds: human: (their words, with the time), decided: (what, with whom), dead end: (what failed and why), found: (a measured fact and where), how: (a command as you ran it), evidence: (a path that lasts).
  A command the whole mission uses goes under How in the handoff file. No ship receipts, emails, hosts or where secrets live. After a compaction the notes of the now leg come by themselves.
Context: return the lines you need, not whole files or outputs. Run a long script from a file. Change a file with an edit, not a rewrite.
Stop: ship what is ready, log each open stream, tell the human in one line. The human runs: mission retire <p>/<s>.
Keep docs/handoff/<s>.md current: mission start reads it when the human starts this mission again.
~~~

### How the switch works

- Start: `mission new --long` fills "mediator". All other missions: "solo".
- On demand: the human says "mediator" or "solo" in the chat. The lead logs the mode line and goes on.
- Kept: the mode line is a normal ledger line on stream `-`. No new format. An old ledger has none: it reads as the start mode.
- Both parts are always in the rules. So a switch needs no new system prompt.

### What I cut, by today's line

- L2: now the "solo:" line.
- L3: cut. The hedge. The Mode line replaces it.
- L4: cut "when permitted" (who permits?). The rest is the Hand-off line.
- L5: cut the six-field list. One log form replaces it.
- L7+L8: one line. Both named `mission send`.
- L9: cut "only when waiting a window costs more than a turn". The two cases say it.
- L10: cut "(a status, a thanks)".
- L12: cut the second claim sentence (dup). Sync and `mission who` are one sentence now, so L17 is gone.
- L13: cut the bracket. The tool prints that itself.
- L16: cut "do not ask it first". "go on" says it.
- L18+L19: one line.
- L21+L22: one line. Cut "(answers, order of work)".
- L23: cut "The reporter makes a decision card from it". No action for the lead.
- L24: cut "the road shows them under the ask".
- L25: cut "has been away", "the design", "a diagram".
- L27: cut "the road shows the rest".
- L28: cut "in this mission ... in the ledger".
- L33-L36: two lines. Cut "such as bun run test -- <file>, bun run smoke, a verify skill script": repo facts. Put back if leads write proxy checks.
- L38: cut "(phases, slices, stops for the human)" and "and plan".
- L40+L41: now flags on the `mission leg` line, and one line of meaning.
- L42: cut "(ship, sign in, a test run)" and "(close keeps the sha)".
- L43: cut "(a preview, a count)" and "by its path".
- L44-L46: moved up into Report. Cut "if the chat has one (buttons, a diagram, a drawing)".
- L47: moved under Ledger.
- Kept, at most a few words shorter: L1, L6, L11, L14, L15, L20, L26, L29-L32, L37, L39, L45, L48.

### What the text needs from code (not done here)

- `rulesLead` fills the start mode: "mediator" when the ledger says long run, else "solo".
- `mission road` shows the last mode line in its head. Then each report carries the mode. This changes CLI output: it needs Duke's yes.
- The golden tests and server/core/texts.ts change with the text.
- The skill: `## Success` to `## Done when`; cut "The work" and "Red flags".

## 3. Open for round 2 with astra

- Both parts always (my pick, +1087 chars for a solo lead), or the mediator part only when the mode is mediator (needs a new delivery at the switch).
- A log line on stream `-` (my pick, no new command), or `mission mode <p>/<s> mediator|solo` (new command name: Duke's yes).
- May a solo lead with 3 or more build legs ask for the switch? My pick: it says so in its report. Only the human switches.
