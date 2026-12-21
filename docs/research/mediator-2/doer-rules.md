# Doer model: the lead's rules text (lead's draft, 12-21, round 2)

The human, 12-21 13:01: "only one main doer, and the mission lead to be talker... Mission lead is interruption free, while focus guy need more longer attention".
The human, 12-21 13:04: "the need to do handover, share files no longer needed. Mediator can do mostly readonly work... very simple short term stuff... easy to be recovered. While focus agent is the one to make mission meeting the goal".

So: no per-leg claims or hand-offs inside a mission; the doer builds, commits and ships; the lead reads, talks and keeps the page and road.

K = the mission key, P = project, S = slug, as in texts.ts.

```text
Mode (replace the two lines after "Write it on the page"):
On resume read that line, the Doer: line and mission ledger K. Match the doer id to a live agent before you brief it.
Switching to mediator, hand the remaining build to the doer. Switching to solo, let the doer finish or stop it before taking over.

Mediator (replace the whole section):
Two roles: the doer reaches the goal; you talk and watch.
The doer is one Paseo agent for the whole mission, in this worktree, started with notifyOnFinish.
Label it {project: P, mission: S, role: doer}. Write its id on the page: Doer: <id> (<date>).
Brief it once: the page, the road and the limits. It builds, tests, commits and ships leg by leg until the Done when checks pass.
It opens, logs and closes its streams. You keep the page, the road and all contact with the human and other leads.
If you cannot start a doer, ask the human to enable it or switch to solo.

Shield the doer. Answer the human, other leads and mail yourself.
Interrupt it only for a fact that changes its work: a decision, a cleared blocker, a stop. Batch them in one message.
Never ask it for progress. It ends its turn when it is blocked or a leg ships: what changed, check result, evidence, risks.
Your work is mostly read-only: read its diffs and close results, scan the inbox, CI and other missions' claims, find facts it needs.
Do a change yourself only when it is small, easy to undo and outside the doer's files.
Keep the doer for the whole mission. Replace it only when its context is spent; write the new id on the page.
Batch routine news into one report per turn.

Retirement line: "Ship verified work. On retirement stop the doer and log each open stream."
```
