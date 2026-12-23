# Manager review and recovery

The lead owns completion and mail. A doer takes an unblocked next leg, records its
checked work, rebases and tests, then sets now with `shipping <sha>` immediately
before pushing. If Git rejects the push, reread the road, rebase, retest and
repeat the shipping check with the current SHA. The same owner may retry
while unblocked. Changing the SHA requires a new passing close after that
shipping mark, even if the stream opened earlier. Repeating the same SHA
preserves its proof. After landing, close the checked stream and set now with
`ready for check <sha>`. The lead reads the current mission, corrections, diff
and proof. Include that SHA in the done text. To return work, set next with the
findings. For a second return, review the brief first.

## Coverage

- Both command paths in test/tinker/levels.test.ts exercise the mail and done
  refusals, fresh closed behavioral proof, the current SHA, dependency order and
  pre-push refusal after a cut. test/remote-doer.test.ts covers remote refusals.
- test/manager-tool.test.ts covers lost reports, an unavailable or unverified
  recipient, retry, coalescing, active work, a cut signal, stale assignments,
  mismatched shipping evidence and the following changes to the road.
- Record a correction immediately as a `human: ...` note without secrets.
  A note from the assigned worker, lead or human restores that worker's leg
  to building, including from ask, ready or done. It invalidates prior evidence.
  Reopening a base puts completed dependents back up for review transitively.
- A lead or human records changed criteria with a `decided: mission changed ...`
  note. This reopens completed legs for review and resets active worker evidence.
  The lead supplies a fresh result against the current mission.
- tla/mediator.tla.ts checks seven runtime decisions over two legs and one
  incoming event. Each has a fault case in tla/breaks.ts. The design model
  explores longer sequences separately.

## Limits

The tool cannot authenticate a speaker from raw timeline text. Saving a direct
chat correction needs the explicit note. A crash before that write can lose it.
Changes to a handoff file alone do not trigger review. The lead attests to reading
the diff and checking the result. The tool checks the reported SHA and at least
one closed passing behavioral stream since the latest take or reset. It does
not inspect the diff, rerun every stream, or enforce the number of returns.

A cut replaces an ask on the same leg. Other questions remain independent.
With the mediator on, the controller checks marked work and signals a verified
worker on cut. Delivery depends on a reachable daemon and current identity.
Pending permissions remain with their existing handler. A signal cannot
guarantee process termination. The shipping check cannot intercept a direct
Git push or a cut arriving after preflight. A ready report without a shipping
mark still requires proof. Older unmarked legs remain readable and do not
trigger recovery. Recovery queues work to a verified idle lead, it does not
provision a replacement. A successful send is remembered in process, with a
stable message ID for retries across restarts.
