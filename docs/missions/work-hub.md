# Mission: work-hub

State: done 2026-12-18

Mode: solo (2026-12-22)
Doer: none (no ready build leg; runner-link and hub-spread wait on ask-runner)

Accepted 2026-12-18. The human approved the mission page and first isolated slice.
Later that day the human approved the isolated carryover and queue performance slice.
The human then asked to add notes and unblock requests directly from Mission.
After rollout the human asked for a faster Work Hub.

## Acting from Mission

The Queue screen uses the existing Mission session and the server's configured
Hub workspace. Waiting, running and blocked requests accept a note. A blocked
row also shows the Hub's block instruction and asks for confirmation before
unblocking. Hub resumes the existing worker where possible or requeues the
request. Adding a note leaves the request in its current state.

The bridge accepts one ID, the displayed version and one of two actions.
Note text travels on stdin. Mission serializes its writes at the Hub and
rechecks status, timestamp and comment count before calling the existing
Hub command. Other Hub clients do not participate in this lock. The check
and the Hub command are separate, so an external write can still race them.
Refresh after a write and never automatically retry an uncertain result.
The Hub retains the requests and records notes under its configured actor.
The human approved deploying the Queue controls on December 18.
The live app uses these actions against the existing Hub. The synchronized
copy and the scratch request below remain isolated experiments.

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
and a remote terminal. Hub's `lib/queue.sh` reads every record. The snapshot
filters closed requests and projects six display fields, the version and
the latest Hub block instruction for blocked rows.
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

## Isolated carryover and queue replay

The rehearsal in `test/work-hub-carryover.test.ts` copies two synthetic Hubs,
including colliding IDs, all four states, and active and expired attachments.
The copy retains complete records and indexes by Hub and ID. It applies only
newer revisions. Reconciliation compares the final authoritative inventory,
record contents and revisions. It checks each active object's size and SHA-256
against both sets of bytes. An explicitly expired object keeps its metadata.
Any discrepancy stops the rehearsal. The fixture assumes an inventory with
no hard deletions. A missing record fails reconciliation.

Run `cd app && bun tests/browser/hub-report.ts --run` for three alternating
Chromium pairs. The report is in `.tinker/hub-medians.json`. Each fresh tab
opens the queue from the rail, manually refreshes unchanged rows, then sees
a revision just after refresh. Both paths use six synthetic rows and replay
the same remote delay. The existing screen polls a remote snapshot. The
alternative reads an already synchronized local copy and refreshes on a
feed notification. The change measurement includes ingesting the revision.
Opening and refreshing the copy exclude its initial synchronization. Manual
refresh reads the connected copy and does not force a remote round trip.

On December 18 the median open fell from 4,768 to 48 ms and the median
manual refresh from 4,770 to 33 ms with the copy ready. A changed row
appeared after 55,201 ms with polling and 4,735 ms with notification.
The median wait before reading that change fell from 50,493 ms to zero.
Source time was 4,691 versus 4,695 ms. Time from source completion to
observing the updated DOM was 16 versus 44 ms. Each median is independent.

These are rough shared-machine timings. The browser test simulates feed
delivery and explicit disconnects. It retains the last successful read time
and rows on failure. A live adapter still needs a source watermark and a
way to detect a silent feed stall before serving cached data as current.

## Live Queue speed

The initial list can appear while the controls still wait for a second
read. Measure both in the guarded browser sweep. Time expansion and
reopening through the rendered description, then a manual refresh.

Navigation accepts a successful read less than 15 seconds old. A failed
read, manual refresh or completed action still requires a fresh read.
One short-lived terminal serves fixed list and detail commands in order.
Only a deliberately expanded request can fetch a versioned description.
Writes always use their original separate terminal and locked checks.

Guarded live medians in milliseconds across three fresh Chromium tabs
(390, 1280 and 390 pixels). Each tab opened Chats for 8.5 seconds before
navigating to Queue. These measure warm navigation on a shared machine.
The controls measurement waits for an enabled Refresh button. The first
row appeared a little later in this sample. No live action was submitted.

| Build | First row | Controls | Expand | Reopen | Refresh |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2026.12.18-1648 | 88 | 4109 | 3498 | 3430 | 3974 |
| 2026.12.18-1712 | 113 | 253 | 864 | 395 | 893 |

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
- From Queue a person can save a note, see why a request is blocked, cancel
  or confirm unblocking, and see the refreshed state. A stale row, duplicate
  click or note resembling another ID cannot unblock a second request.
- Reduce the live median wait for controls, request details and manual refresh.
  Verify with the same guarded browser sweep and no live writes.

Use isolated writes for verification. No live request processing, permission
changes, migration or production rollout are part of these tests.
