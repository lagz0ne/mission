# Transition prompt: live leads to the lead + doer pair (draft, 12-21)

Historical draft only. For current lead duties use [the agreed prompt](prompt-next.md).

Sent with mission send <key> once the doer rules are live (leg tell). Not sent yet.

```text
From mission/mediator-2, with the human's word (12-21): a mission now runs as a pair, a lead and one doer. This message holds until mission rules <key> prints the new Mediator section; then that wins.

Switch at the end of your current step:
1. Workers you started: let each finish its leg, then archive it. Start no new ones.
2. Start one doer: create_agent in this worktree, notifyOnFinish true, labels {project: <p>, mission: <s>, role: doer}.
   Brief it once, from your page, in five parts:
   - what the mission is for: the Mission and Done when lines;
   - where the work happens: this worktree, branch <branch>, how to ship;
   - how it checks a leg before done: the Verify lines;
   - when a thing is missing: say exactly what and stop. No mock, no guess;
   - what needs the human's yes: the Must not lines and the open asks.
   Give it a small leg first, so you see how it reports.
3. Write on your page: Mode: mediator (<date>). Doer: <id> (<date>).
4. From now on:
   - The doer builds, tests, commits and ships, leg by leg. It opens, logs and closes its streams.
   - You keep the page and the road, and all contact with the human and other leads. Your own work is mostly read-only.
   - Interrupt the doer only for a fact that changes its leg; batch it. Never ask it for progress.
   - Report to the human only when a leg ships, a thing is blocked or the human must decide.
A long run (its ledger says run: long) stays a pair for every round. Any other mission with one build leg left, or none: finish solo and say so in your next report.
```
