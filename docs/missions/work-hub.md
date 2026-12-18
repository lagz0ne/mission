# Mission: work-hub

Accepted 2026-12-18. The human approved the mission page and first isolated slice.

A lead can request a change on the machine running its mission, follow progress
in Mission and check the result without gaining host privileges.

## What runs today

`hubq send` creates a request in the Hub's JetStream KV bucket. The displayed
sender can differ from the authenticated writer. Keep both. A watch and a
resync timer trigger `work q tick`. A background Paseo worker claims the oldest
request at the highest priority with a revision check. A lease allows recovery.
The worker reports progress, blocks with a reason or closes with a result.
Senders pull answers with `hubq wait`. Claims alone cannot prevent a repeated
effect after a crash. Root, secrets, destructive actions, exposure changes and
cross-project access require human intervention.

`app/src/paseo/queue.ts` reads on mount, refresh and visibility return, and
every 60 seconds while visible. It retains the last successful list on error.
`queue.server.ts` shares concurrent reads and uses the configured Paseo route
and a remote terminal. Hub's `lib/queue.sh` reads every record before stripping
comments. The app filters closed requests and projects six display fields.
This view omits history, approval and attachment data.

## Baseline on December 18

Five serial read-only probes returned six rows each. Median elapsed time
through the remote snapshot was 4,691 ms, including connection setup.
This is a rough shared-machine observation. A fresh Chromium queue view
in an already open app replayed that delay with six synthetic rows.
From navigation to the first visible row took 4,964 ms. Manual refresh
took 4,831 ms. A change made immediately after refresh appeared in 54,996 ms,
including 50,222 ms before the next read, 4,692 ms in the simulated source
and 82 ms to display. This single replay measures polling, not real worker
completion or full app startup. Repeat with multiple samples before comparing.

## First isolated slice

Use two isolated fixture hosts. A linked mission requests a project scratch
directory on host B. Only B's handler can create it in its private fixture
root. Send a typed operation and project ID, never a command or arbitrary path.
Resolve the requester and target from the authenticated mission and its current
placement. Reject the wrong host, a changed placement or an unknown project.

Home records the request ID, actor, target, priority and payload digest in
the central ledger. The designated host owner approves that exact operation
or declines. A missing approval or offline host shows a specific blocked
reason. Use the existing Paseo route for dispatch and the mediator for
notifications. A delayed message cannot authorize work or lose the result.

The handler claims the ID durably, verifies approval and reports progress.
Use an exclusive directory create under a trusted parent keyed by request ID.
After a lost acknowledgement, check the directory identity and ownership
before returning the same receipt. Block on conflicting state or ID reuse
with a different payload. The requester can ask the handler to recheck
the receipt against host, project, ID and directory metadata.

## Existing requests and the queue

Start with a read-only projection keyed by Hub identity and original ID.
Keep Hub authoritative. Compare all records by ID and revision, including
closed work, labels, sender and writer, timestamps, comments, leases, outcomes
and attachment digests. Verify object bytes separately. Replay concurrent
updates and reconcile again before any cutover. Stop on a mismatch. Turning
off the projection leaves Hub intact. Never re-enqueue an imported request.

## Done when

- Local and linked tests prove that only the approved handler acts. Denials,
  offline targets, changed placement and duplicate deliveries cause no extra
  change, including a crash between directory creation and receipt.
- The requester sees progress, blocked reasons and a verifiable receipt even
  after reconnect. A forged receipt fails verification.
- A carryover rehearsal preserves every fixture record and attachment. An
  omitted comment or altered digest fails reconciliation.
- Repeat cold open, refresh and change visibility on the same fixture before
  and after. Report source wait and rendering separately. Improve the median
  time to a changed row without regressing open or refresh. Preserve sender,
  priority and state. Show last success time, stale data and unavailability
  distinctly from a successful empty queue.

No live requests, permission changes, migration or production rollout are
part of this proposal.
