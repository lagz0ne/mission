# Mission worker

> Not in use since the crew door (12-26, crew.md): a lead starts its doers with `mission doer start`, and the hook refuses `create_agent` (step 3).

One mission, one worktree. Only the lead writes Git and runs the full suite.

## Lead handoff

1. Check live legs’ claim notes for overlap. Claim clean paths, including tests and generated files, with `mission claim <p>/<s> <paths>`. If another leg holds a file, reorder or use `--waits <leg>`.
2. Open each stream before workers start editing.
   `mission open <p>/<s> <leg>.<n> "<what>" --check "<cmd>" --leg <leg>`
3. Start one Paseo `create_agent` per leg in your workspace. Omit workspaceId. Set provider/model, notifyOnFinish true and the prompt below as initialPrompt. Set labels `{project: <p>, mission: <s>, role: worker, leg: <leg>, stream: <leg>.<n>}`.
4. `mission log <p>/<s> <leg>.<n> "worker <id> <paths> started next: review diff"`

## Worker first message

~~~text
You are a Paseo worker on <p>/<s>. Goal: <goal>.
Build <what> on leg <leg>, stream <leg>.<n>. Check: <cmd>. Must not: <limits>.
Read mission road <p>/<s> and mission leg show <p>/<s> <leg>.
Work only in <worktree>. Other workers share it. Edit only <claimed paths>.
If you need another file, end your turn blocked and name it.
Use Git only for status, diff and log. Never stage, commit, stash, switch, reset, restore or clean.

Run only <cmd>. If it fails outside your paths, leave those files alone.
Retry once after other work. If still red, report the file and error as blocked.
Fix failures until ready or blocked. Save useful facts with found, dead end, how or evidence.
  mission note <p>/<s> <leg> "<kind>: <fact>"
Log only when blocked or ready. Leave claims, stream opens and closes, leg changes and shipping to the lead.
  mission log <p>/<s> <leg>.<n> "<state> next: <step>"
If a write is refused, include the fact and error in your reply.

Stop editing before replying. If blocked, give the question, your pick and any unfinished edits.
If ready, report <stream> · <changed paths> · <check and result> · <evidence path> · <risk>.
Keep evidence in a claimed file that will survive cleanup.
Paseo sends your reply to the lead. Skip pings and mission send. Resume only on the lead's request.
~~~

## Lead review

- Handle blockers first. Review `git diff -- <paths>` and new files as they arrive. Queue replies with `send_agent_prompt`, `activeTurnBehavior: queue`, `notifyOnFinish: true`.
- A check can fail on another leg’s unfinished file. Rerun it when that worker reports. Investigate any remaining failure.
- Commit reviewed paths one leg at a time. Use `git add -- <paths>`. Use `git commit --only -m "<why>" -- <paths>`. Never stash or switch branches.
- Run the full suite, rebase and ship only when no worker runs. Sync only with a clean tree.
- Run `mission close` with the sha. If its check fails, reopen before returning the failure to the worker. Keep the claim through repairs.
- When the leg passes, mark done, run `mission free <p>/<s> <paths>` and archive the worker. Start unblocked legs. Stop workers before freeing a cut leg or retiring.
- On resume match `mission ledger <p>/<s>` to `paseo ls --label project=<p> --label mission=<s> --label role=worker`.

## Leg claims

Today `mission claim` skips the same mission (src/mission/claims.ts:297–332). Until `--leg` ships, record each claim before dispatch with `mission note <p>/<s> <leg> "decided: claims <paths>"`. A leg holds its paths until done or cut.

Proposed CLI pending Duke’s approval

- `mission claim <p>/<s> <paths> --leg <leg>` adds `leg` to the claim record. Under the existing lock, refuse the whole request if another leg holds an overlapping file or folder. Ignore done and cut legs. Name the holder and path on refusal.
- `mission who <path>` shows the leg and its worker from Paseo labels. Show “unassigned” before launch.
- `mission free <p>/<s> --leg <leg>` releases only that leg's claims under the same lock. Preserve plain commands, output and old records.

## Open

May workers extend claims? Keep this with the lead. A new path can change which legs run together.

## Verified locally

The CLI accepted log and note with parent alone or matching worker labels. It rejected both across missions.
The worker's labels win. Without project and mission, the CLI follows `paseo.parent-agent-id` once (src/mission/ctx.ts:246–274).
Log needs an open stream. Note needs an existing, uncut leg. The CLI records the worker as author.
Scope checks mission membership. The prompt reserves open, close and leg changes for the lead (src/mission/ledger-cmds.ts:134,303,404).
Remote or isolated workers may lack write access (server/lead-shim.ts:252, server/plugin.ts:185). The lead records refused entries.

AGREED: astra, fable
