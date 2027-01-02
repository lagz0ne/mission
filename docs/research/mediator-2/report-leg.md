# report-leg: a finish for a leg that no test can prove (design, no code)

Two kinds: a read-only report; operations work proved by a run of the real service (create/zero-issues.guide-sync).
## What blocks an honest done today
- The doer's ready mark needs a passed "behavior" check since the take (shared/review.ts:211).
- The lead's done needs that ready mark and that check, on every leg a doer holds (shared/review.ts:230).
- "behavior" is read off the check's words (src/mission/ledger.ts:51). A file check, or a real run of a timer job with a state read, is "proxy".
- So a leg like this stays open, or is closed on an unrelated test, and then shows ✔: "a run passed". That is the false case.
- By accident, the lead can set the leg next, then now, then done: the doer drops off, no check is asked, ✔? shows. Any leg, code too.
## Ways
A. Write that path into the lead rules. No code, no new command or output. Done in a day, shows ✔?.
   Against: nothing limits it to such legs, and it rests on the hole: the doer's work leaves the leg's state.
B. A declared leg. Its text, written by the lead or the human before a doer takes it, starts "report:" or "ops:".
   For it only, ready and done take a passed check of any kind that saved a file: the check prints
   "evidence: <path>", and the ledger keeps path and sha256 (it does this today). No new command or road mark.
   New: the two words, one refusal line, and done on such a leg is allowed where it is refused now.
C. A new word on done (the lead says how it was checked) and a new road mark: "checked by a run of the service or
   by reading, no test". Says guide-sync better than ✔? does. New command and output (the app reads the marks
   too, app/src/components/report-text.ts:124): the human's question.

## How the road shows it (B)
- ✔? in every case, "done, no run proves it". Never ✔, never counted in "proven by a run": the kept check is not
  behavior, and a declared leg is not proven even when one of its checks is.
- So for ops work that did run, ✔? says less than happened: the price of no new mark.

## What stops misuse for code work
- Declared before the take, by lead or human; a code leg cannot be renamed into one after the work.
- It can only earn ✔?, so using it for code shows as unproven to the human.
- "report:" may change nothing outside docs/: its "shipping <sha>" is refused then. "ops:" may change files of the repo.
- Limit: code shipped under "ops:", in another repo, or with no shipping mark is not stopped. The lead reads the diff.
- Close the accidental path with it: a leg taken back from a doer keeps asking for its check until a new doer or a cut.
  Without this, B guards nothing.

## Pick
B, with the accidental path closed in the same change. It fits both cases, adds no command and no road mark, and what it
records is a file with its sha256, not a lead's sentence. The two words and the refusal line are new, so the human
says yes or no to them (the lead brings it). If the answer is no: A, written as it is, with its weakness said.
Loss with B: the lead's takeover path closes. A lead who takes a doer's leg over and finishes it must cut it and add a new one.
Work accepted already (guide-sync): add a new "ops:" leg whose check runs the sync, reads the timer and saves both
(evidence:), then cut the old leg with a pointer to it. To be tested on a copy of such a ledger before it is used.
